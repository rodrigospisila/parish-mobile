import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import api from '../config/api';
import { TITHE_HIDDEN } from '../config/storeRules';
import { isTitheNotification } from '../utils/notificationRoute';
import { Event } from './eventService';
import { MassSchedule, eventTypeLabels, massScheduleTypeLabels } from '../types';
import { descreverRecorrencia, ehMensal } from '../utils/recorrencia';
import { chaveDataCivil, dataCivilComHora, formatarDataCivil } from '../utils/dataCivil';
import { proximaOcorrenciaValida, suspensaoNoDia, suspensoesDe } from '../utils/suspensoes';

/**
 * Horário semanal com suspensões à vista ("não haverá"): em vez do lembrete
 * repetido (que não sabe pular uma data), agenda avulsos para as próximas
 * ocorrências válidas. O iOS guarda no máximo 64 avisos locais: o padrão é 6
 * por horário e sobe até 12 (três meses) quando a soma ainda cabe no limite
 * (R3#55). O reagendamento ao abrir/voltar ao app renova a lista.
 */
const MAX_WEEKLY_REMINDERS_WITH_SUSPENSIONS = 6;
const MAX_WEEKLY_REMINDERS_WITH_SUSPENSIONS_EXTENDED = 12;
/** Limite de avisos locais pendentes do iOS, com folga para os de escala/teste. */
const IOS_LOCAL_NOTIFICATION_LIMIT = 64;
const LOCAL_NOTIFICATION_RESERVE = 4;

/**
 * Lembretes avulsos por horário semanal com suspensão: o máximo que cabe no
 * limite do iOS dividido entre esses horários, entre 6 (o de sempre) e 12.
 */
export const weeklyRemindersBudget = (alreadyScheduled: number, otherSchedules: number, withSuspensions: number): number => {
  if (withSuspensions <= 0) return MAX_WEEKLY_REMINDERS_WITH_SUSPENSIONS;
  const free = IOS_LOCAL_NOTIFICATION_LIMIT - LOCAL_NOTIFICATION_RESERVE - alreadyScheduled - otherSchedules;
  const perSchedule = Math.floor(free / withSuspensions);
  return Math.max(MAX_WEEKLY_REMINDERS_WITH_SUSPENSIONS, Math.min(MAX_WEEKLY_REMINDERS_WITH_SUSPENSIONS_EXTENDED, perSchedule));
};

/** Reagendamento ao voltar ao primeiro plano: no máximo 1 vez a cada 6 h (R3#55). */
export const FOREGROUND_RESCHEDULE_INTERVAL_MS = 6 * 60 * 60 * 1000;
let lastRescheduleAt = 0;

/** Marca que os lembretes acabaram de ser refeitos (abertura do app ou volta ao primeiro plano). */
export const markNotificationsRescheduled = (now: number = Date.now()): void => {
  lastRescheduleAt = now;
};

/** Já passou o intervalo desde o último reagendamento? */
export const isForegroundRescheduleDue = (now: number = Date.now()): boolean =>
  now - lastRescheduleAt >= FOREGROUND_RESCHEDULE_INTERVAL_MS;

/**
 * Assinatura das suspensões ("não haverá") dos horários favoritos: horário +
 * datas suspensas, em ordem. Mudou em relação ao último agendamento = alguém
 * marcou (ou desfez) um "não haverá" e os lembretes locais precisam ser
 * refeitos NA HORA, sem esperar as 6 h — senão o aviso de uma missa suspensa
 * hoje ainda dispara.
 */
export const massSuspensionsSignature = (schedules: MassSchedule[]): string =>
  schedules
    .map((schedule) => ({ id: schedule.id, dates: suspensoesDe(schedule).map((c) => c.date) }))
    .filter((entry) => entry.dates.length > 0)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((entry) => `${entry.id}:${entry.dates.join(',')}`)
    .join('|');

/** Assinatura usada no último agendamento dos horários fixos (null = ainda não agendou nesta sessão). */
let lastSuspensionsSignature: string | null = null;

/**
 * As suspensões dos favoritos mudaram desde o último agendamento? Antes do
 * primeiro agendamento da sessão responde false: a abertura do app já
 * reagenda com dados novos (NotificationContext).
 */
export const haveMassSuspensionsChanged = (schedules: MassSchedule[]): boolean =>
  lastSuspensionsSignature !== null && lastSuspensionsSignature !== massSuspensionsSignature(schedules);

// Chaves para AsyncStorage
const NOTIFICATION_SETTINGS_KEY = '@parish_notification_settings';
const SCHEDULED_NOTIFICATIONS_KEY = '@parish_scheduled_notifications';

// Configuração padrão de como as notificações são exibidas
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

// Interface para configurações de notificação
export interface NotificationSettings {
  enabled: boolean;
  eventReminders: boolean;
  rosterReminders: boolean;
  reminderTime: number; // minutos antes do evento (ex: 60 = 1 hora antes)
}

// Configurações padrão
const defaultSettings: NotificationSettings = {
  enabled: true,
  eventReminders: true,
  rosterReminders: true,
  reminderTime: 60, // 1 hora antes
};

// Interface para notificação agendada
interface ScheduledNotification {
  id: string;
  eventId: string;
  scheduledTime: string;
}

const weekdayLabels = [
  'Domingo',
  'Segunda',
  'Terça',
  'Quarta',
  'Quinta',
  'Sexta',
  'Sábado',
];

/** Antecedência do lembrete por extenso: "1 hora", "2 horas", "1 hora e 30 minutos", "15 minutos". */
const formatLeadTime = (minutesBefore: number): string => {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (minutesBefore < 60) return plural(minutesBefore, 'minuto', 'minutos');
  const hours = Math.floor(minutesBefore / 60);
  const rest = minutesBefore % 60;
  return rest ? `${plural(hours, 'hora', 'horas')} e ${plural(rest, 'minuto', 'minutos')}` : plural(hours, 'hora', 'horas');
};

/**
 * Evento de dia inteiro que começa à 00:00 (mesmo critério do Calendário e do
 * backend: fim 00:00 de outro dia, ≥ 24 h, ou sem fim — menos a Missa do Galo,
 * que tem hora). Começo em outra hora tem horário de verdade: aviso normal.
 */
const isAllDayEvent = (event: Event): boolean => {
  const start = new Date(event.startDate);
  if (start.getHours() !== 0 || start.getMinutes() !== 0) return false;
  if (!event.endDate) return event.type !== 'MASS';
  const end = new Date(event.endDate);
  if (end.getTime() - start.getTime() >= 24 * 60 * 60 * 1000) return true;
  return end.getHours() === 0 && end.getMinutes() === 0 && end.toDateString() !== start.toDateString();
};

const parseTime = (time: string) => {
  const [hourStr, minuteStr] = time.split(':');
  const hour = Number(hourStr);
  const minute = Number(minuteStr);
  return { hour, minute };
};

const computeReminderTime = (
  dayOfWeek: number,
  hour: number,
  minute: number,
  minutesBefore: number,
) => {
  const totalMinutes = dayOfWeek * 1440 + hour * 60 + minute;
  let reminderMinutes = totalMinutes - minutesBefore;
  const weekMinutes = 7 * 1440;

  while (reminderMinutes < 0) {
    reminderMinutes += weekMinutes;
  }

  const reminderDay = Math.floor(reminderMinutes / 1440) % 7;
  const timeMinutes = reminderMinutes % 1440;
  const reminderHour = Math.floor(timeMinutes / 60);
  const reminderMinute = timeMinutes % 60;

  return { reminderDay, reminderHour, reminderMinute };
};

/** Estado da permissão de notificação, SEM abrir o diálogo do sistema. */
export type NotificationPermissionState = 'granted' | 'denied' | 'undetermined';

export const getNotificationPermissionState = async (): Promise<{
  status: NotificationPermissionState;
  canAskAgain: boolean;
}> => {
  if (!Device.isDevice) {
    return { status: 'denied', canAskAgain: false };
  }
  try {
    const { status, canAskAgain } = await Notifications.getPermissionsAsync();
    const normalized: NotificationPermissionState =
      status === 'granted' ? 'granted' : status === 'denied' ? 'denied' : 'undetermined';
    if (normalized === 'granted') await ensureNotificationChannels().catch(() => undefined);
    return { status: normalized, canAskAgain: canAskAgain !== false };
  } catch {
    return { status: 'undetermined', canAskAgain: true };
  }
};

/**
 * Solicita permissão para enviar notificações (abre o diálogo do sistema se
 * ainda não foi respondido). Só deve ser chamada depois da explicação do app
 * (NotificationPrimer) ou de um gesto do usuário no Perfil.
 */
export const requestNotificationPermissions = async (): Promise<boolean> => {
  if (!Device.isDevice) {
    console.log('Notificações push não funcionam em emuladores');
    return false;
  }

  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;

  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }

  if (finalStatus !== 'granted') {
    console.log('Permissão para notificações não concedida');
    return false;
  }

  await ensureNotificationChannels();
  return true;
};

/** Canais do Android (idempotente: recriar só atualiza nome/descrição). */
const ensureNotificationChannels = async (): Promise<void> => {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'Padrão',
      importance: Notifications.AndroidImportance.MAX,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#2196F3',
    });

    await Notifications.setNotificationChannelAsync('events', {
      name: 'Eventos',
      description: 'Lembretes de eventos da comunidade',
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#2196F3',
    });

    await Notifications.setNotificationChannelAsync('rosters', {
      name: 'Escalas',
      description: 'Lembretes de escalas de serviço',
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#FF9800',
    });
  }
};

/**
 * Obtém o token de push notification (para notificações remotas)
 */
export const getPushToken = async (): Promise<string | null> => {
  if (!Device.isDevice) {
    return null;
  }

  try {
    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    
    if (!projectId) {
      console.log('Project ID não encontrado');
      return null;
    }

    const token = await Notifications.getExpoPushTokenAsync({ projectId });
    return token.data;
  } catch (error) {
    console.error('Erro ao obter push token:', error);
    return null;
  }
};

/**
 * Salva as configurações de notificação
 */
export const saveNotificationSettings = async (settings: NotificationSettings): Promise<void> => {
  try {
    await AsyncStorage.setItem(NOTIFICATION_SETTINGS_KEY, JSON.stringify(settings));
  } catch (error) {
    console.error('Erro ao salvar configurações de notificação:', error);
  }
};

/**
 * Carrega as configurações de notificação
 */
export const loadNotificationSettings = async (): Promise<NotificationSettings> => {
  try {
    const stored = await AsyncStorage.getItem(NOTIFICATION_SETTINGS_KEY);
    if (stored) {
      return { ...defaultSettings, ...JSON.parse(stored) };
    }
  } catch (error) {
    console.error('Erro ao carregar configurações de notificação:', error);
  }
  return defaultSettings;
};

/**
 * Agenda uma notificação local para um evento
 */
export const scheduleEventNotification = async (
  event: Event,
  minutesBefore: number = 60
): Promise<string | null> => {
  try {
    const settings = await loadNotificationSettings();

    if (!settings.enabled || !settings.eventReminders) {
      return null;
    }

    // Cancelado não acontece; rascunho ainda não foi anunciado (o lembrete do
    // servidor também ignora os dois)
    if (event.status === 'CANCELLED' || event.status === 'DRAFT') {
      return null;
    }

    const eventDate = new Date(event.startDate);
    // Dia inteiro começa à 00:00: "em 1 hora" sairia às 23:00 da véspera.
    // Avisa às 8:00 do dia (ou às 19:00 da véspera com antecedência de 1 dia ou mais)
    const allDay = isAllDayEvent(event);
    const dayBefore = allDay && minutesBefore >= 24 * 60;
    const notificationDate = allDay
      ? new Date(eventDate.getFullYear(), eventDate.getMonth(), eventDate.getDate() - (dayBefore ? 1 : 0), dayBefore ? 19 : 8, 0, 0, 0)
      : new Date(eventDate.getTime() - minutesBefore * 60 * 1000);

    // Não agendar se a data já passou
    if (notificationDate <= new Date()) {
      return null;
    }

    // Mapeia tipo de evento para texto amigável
    const eventTypeLabel = eventTypeLabels[event.type] || event.type;
    const timeLabel = formatLeadTime(minutesBefore);
    const title = allDay
      ? `${dayBefore ? 'Amanhã' : 'Hoje'}: ${event.title}`
      : `📅 ${eventTypeLabel} em ${timeLabel}`;
    const body = allDay
      ? event.location || eventTypeLabel
      : event.location ? `${event.title} · ${event.location}` : event.title;

    const notificationId = await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        data: { eventId: event.id, type: 'event_reminder' },
        sound: true,
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: notificationDate,
        channelId: 'events',
      },
    });

    // Salvar referência da notificação agendada
    await saveScheduledNotification({
      id: notificationId,
      eventId: event.id,
      scheduledTime: notificationDate.toISOString(),
    });

    return notificationId;
  } catch (error) {
    console.error('Erro ao agendar notificação:', error);
    return null;
  }
};

/**
 * Agenda notificacao local recorrente para um horario fixo de missa
 */
export const scheduleMassScheduleNotification = async (
  schedule: MassSchedule,
  minutesBefore: number = 60,
  maxWeeklyReminders: number = MAX_WEEKLY_REMINDERS_WITH_SUSPENSIONS
): Promise<string | null> => {
  try {
    const settings = await loadNotificationSettings();

    if (!settings.enabled || !settings.eventReminders) {
      return null;
    }

    const { hour, minute } = parseTime(schedule.time);
    if (Number.isNaN(hour) || Number.isNaN(minute)) {
      return null;
    }

    const typeLabel = massScheduleTypeLabels[schedule.type] || schedule.type;
    const timeLabel = formatLeadTime(minutesBefore);

    if (schedule.isSpecial && schedule.specialDate) {
      // Data só-dia (A20): '2026-10-12T00:00:00.000Z' é 12/10, não 11/10 às 21:00
      const notificationDate = dataCivilComHora(schedule.specialDate, schedule.time);
      if (!notificationDate) return null;
      // Especial suspensa ("não haverá"): sem lembrete
      const dayKey = chaveDataCivil(schedule.specialDate);
      if (dayKey && suspensaoNoDia(schedule, dayKey)) return null;
      const reminderDate = new Date(notificationDate.getTime() - minutesBefore * 60 * 1000);

      if (reminderDate <= new Date()) {
        return null;
      }

      const bodyLabel = formatarDataCivil(schedule.specialDate);
      return await Notifications.scheduleNotificationAsync({
        content: {
          title: `${typeLabel} especial em ${timeLabel}`,
          body: schedule.notes
            ? `${bodyLabel} ${schedule.time} - ${schedule.notes}`
            : `${bodyLabel} ${schedule.time}`,
          data: { massScheduleId: schedule.id, type: 'mass_schedule_reminder' },
          sound: true,
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: reminderDate,
          channelId: 'events',
        },
      });
    }

    // Recorrência mensal: um único aviso para a próxima ocorrência. Repetir
    // toda semana anunciaria missas que não acontecem.
    if (ehMensal(schedule)) {
      // Pula as datas suspensas ("não haverá")
      const proxima = proximaOcorrenciaValida(schedule, schedule.time, new Date());
      if (!proxima) return null;
      const lembrete = new Date(proxima.getTime() - minutesBefore * 60 * 1000);
      if (lembrete <= new Date()) return null;
      const quando = descreverRecorrencia(schedule);
      return await Notifications.scheduleNotificationAsync({
        content: {
          title: `${typeLabel} em ${timeLabel}`,
          body: schedule.notes
            ? `${quando}, ${schedule.time} - ${schedule.notes}`
            : `${quando}, ${schedule.time}`,
          data: { massScheduleId: schedule.id, type: 'mass_schedule_reminder' },
          sound: true,
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: lembrete,
          channelId: 'events',
        },
      });
    }

    if (schedule.dayOfWeek === null || schedule.dayOfWeek === undefined) return null;

    const weekdayName = weekdayLabels[schedule.dayOfWeek] || 'Dia';
    if (suspensoesDe(schedule).length > 0) {
      // Semanal com suspensão à vista: lembretes avulsos, pulando os dias suspensos
      let firstId: string | null = null;
      let base = new Date();
      for (let i = 0; i < maxWeeklyReminders; i += 1) {
        const occurrence = proximaOcorrenciaValida(schedule, schedule.time, base);
        if (!occurrence) break;
        base = new Date(occurrence.getFullYear(), occurrence.getMonth(), occurrence.getDate() + 1, 0, 0, 0, 0);
        const reminder = new Date(occurrence.getTime() - minutesBefore * 60 * 1000);
        if (reminder <= new Date()) continue;
        const id = await Notifications.scheduleNotificationAsync({
          content: {
            title: `${typeLabel} em ${timeLabel}`,
            body: schedule.notes ? `${weekdayName} ${schedule.time} - ${schedule.notes}` : `${weekdayName} ${schedule.time}`,
            data: { massScheduleId: schedule.id, type: 'mass_schedule_reminder' },
            sound: true,
          },
          trigger: {
            type: Notifications.SchedulableTriggerInputTypes.DATE,
            date: reminder,
            channelId: 'events',
          },
        });
        firstId = firstId ?? id;
      }
      return firstId;
    }

    const { reminderDay, reminderHour, reminderMinute } = computeReminderTime(
      schedule.dayOfWeek,
      hour,
      minute,
      minutesBefore,
    );

    const weekdayLabel = weekdayLabels[schedule.dayOfWeek] || 'Dia';
    // WEEKLY existe no iOS e no Android (CALENDAR é só do iOS: no Android dava
    // erro e o lembrete da missa favorita nunca era agendado). 1 = domingo.
    return await Notifications.scheduleNotificationAsync({
      content: {
        title: `${typeLabel} em ${timeLabel}`,
        body: schedule.notes
          ? `${weekdayLabel} ${schedule.time} - ${schedule.notes}`
          : `${weekdayLabel} ${schedule.time}`,
        data: { massScheduleId: schedule.id, type: 'mass_schedule_reminder' },
        sound: true,
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
        weekday: reminderDay + 1,
        hour: reminderHour,
        minute: reminderMinute,
        channelId: 'events',
      },
    });
  } catch (error) {
    console.error('Erro ao agendar notificação de missa fixa:', error);
    return null;
  }
};

/**
 * Cancela uma notificação agendada
 */
export const cancelNotification = async (notificationId: string): Promise<void> => {
  try {
    await Notifications.cancelScheduledNotificationAsync(notificationId);
    await removeScheduledNotification(notificationId);
  } catch (error) {
    console.error('Erro ao cancelar notificação:', error);
  }
};

/**
 * Cancela todas as notificações agendadas
 */
export const cancelAllNotifications = async (): Promise<void> => {
  try {
    await Notifications.cancelAllScheduledNotificationsAsync();
    await AsyncStorage.removeItem(SCHEDULED_NOTIFICATIONS_KEY);
  } catch (error) {
    console.error('Erro ao cancelar todas as notificações:', error);
  }
};

/** Tipos (`content.data.type`) dos lembretes locais que o app agenda. */
export type LocalReminderType = 'event_reminder' | 'mass_schedule_reminder' | 'roster_reminder';

/**
 * Cancela só os lembretes locais dos tipos pedidos. O reagendamento usa isto
 * no lugar do "cancelar tudo": quando a consulta de eventos falha (ou o
 * recurso não está ativo na comunidade), os lembretes dos horários fixos
 * favoritos continuam de pé — e vice-versa. Devolve false se não conseguiu
 * listar (aí nada foi cancelado e quem chamou não deve reagendar em dobro).
 */
export const cancelNotificationsByType = async (types: LocalReminderType[]): Promise<boolean> => {
  let scheduled: Notifications.NotificationRequest[];
  try {
    scheduled = await Notifications.getAllScheduledNotificationsAsync();
  } catch (error) {
    console.error('Erro ao listar notificações para cancelar:', error);
    return false;
  }
  const wanted = new Set<string>(types);
  let ok = true;
  for (const request of scheduled) {
    const type = (request.content?.data as { type?: unknown } | undefined)?.type;
    if (typeof type !== 'string' || !wanted.has(type)) continue;
    try {
      await Notifications.cancelScheduledNotificationAsync(request.identifier);
    } catch (error) {
      ok = false;
      console.error('Erro ao cancelar notificação:', error);
    }
  }
  if (wanted.has('event_reminder')) {
    // Referências guardadas só dos lembretes de evento/escala
    await AsyncStorage.removeItem(SCHEDULED_NOTIFICATIONS_KEY).catch(() => undefined);
  }
  return ok;
};

/**
 * Lista todas as notificações agendadas
 */
export const getScheduledNotifications = async (): Promise<Notifications.NotificationRequest[]> => {
  try {
    return await Notifications.getAllScheduledNotificationsAsync();
  } catch (error) {
    console.error('Erro ao listar notificações agendadas:', error);
    return [];
  }
};

/**
 * Envia uma notificação local imediata (para testes)
 */
export const sendTestNotification = async (): Promise<void> => {
  await Notifications.scheduleNotificationAsync({
    content: {
      title: '🔔 Teste de Notificação',
      body: 'As notificações estão funcionando corretamente!',
      data: { type: 'test' },
    },
    trigger: null, // Envia imediatamente
  });
};

/**
 * Central de avisos: quando a pessoa abriu a lista pela última vez (ms; 0 =
 * nunca). Avisos mais novos que isso são "novos" (o servidor ainda não guarda
 * lido/não lido) — a tela marca e o sino do Início pode contar.
 */
const NOTICES_LAST_SEEN_KEY = '@parish:notices:lastSeenAt';

export const getNoticesLastSeenAt = async (): Promise<number> => {
  try {
    const stored = Number(await AsyncStorage.getItem(NOTICES_LAST_SEEN_KEY));
    return Number.isFinite(stored) && stored > 0 ? stored : 0;
  } catch {
    return 0;
  }
};

export const markNoticesSeen = async (at: number = Date.now()): Promise<void> => {
  await AsyncStorage.setItem(NOTICES_LAST_SEEN_KEY, String(at)).catch(() => undefined);
};

/**
 * Quantos avisos chegaram depois da última abertura da central (sino do
 * Início). Nunca abriu = 0 (sem número enorme no primeiro uso); falha de rede
 * = 0 (o sino só perde o número). No iOS os avisos do dízimo não contam: a
 * central também os esconde.
 */
export const countUnseenNotices = async (): Promise<number> => {
  const lastSeenAt = await getNoticesLastSeenAt();
  if (!lastSeenAt) return 0;
  try {
    const { data } = await api.get<Array<{ type?: string; createdAt?: string; data?: Record<string, unknown> | null }>>(
      '/notifications/mine',
    );
    return (Array.isArray(data) ? data : []).filter((notice) => {
      if (TITHE_HIDDEN && isTitheNotification(notice.data, notice.type)) return false;
      const createdAt = notice.createdAt ? new Date(notice.createdAt).getTime() : 0;
      return createdAt > lastSeenAt;
    }).length;
  } catch {
    return 0;
  }
};

// ============================================
// Funções auxiliares internas
// ============================================

const saveScheduledNotification = async (notification: ScheduledNotification): Promise<void> => {
  try {
    const stored = await AsyncStorage.getItem(SCHEDULED_NOTIFICATIONS_KEY);
    const notifications: ScheduledNotification[] = stored ? JSON.parse(stored) : [];
    notifications.push(notification);
    await AsyncStorage.setItem(SCHEDULED_NOTIFICATIONS_KEY, JSON.stringify(notifications));
  } catch (error) {
    console.error('Erro ao salvar notificação agendada:', error);
  }
};

const removeScheduledNotification = async (notificationId: string): Promise<void> => {
  try {
    const stored = await AsyncStorage.getItem(SCHEDULED_NOTIFICATIONS_KEY);
    if (stored) {
      const notifications: ScheduledNotification[] = JSON.parse(stored);
      const filtered = notifications.filter((n) => n.id !== notificationId);
      await AsyncStorage.setItem(SCHEDULED_NOTIFICATIONS_KEY, JSON.stringify(filtered));
    }
  } catch (error) {
    console.error('Erro ao remover notificação agendada:', error);
  }
};

/**
 * Agenda notificações para uma lista de eventos.
 * `shouldContinue` é conferido a cada item: saiu da conta no meio, para.
 */
export const scheduleNotificationsForEvents = async (
  events: Event[],
  shouldContinue: () => boolean = () => true,
): Promise<void> => {
  const settings = await loadNotificationSettings();

  if (!settings.enabled || !settings.eventReminders) {
    return;
  }

  for (const event of events) {
    if (!shouldContinue()) return;
    await scheduleEventNotification(event, settings.reminderTime);
  }
};

/**
 * Agenda notificacoes para horarios fixos favoritados.
 * `shouldContinue` é conferido a cada item: saiu da conta no meio, para.
 */
export const scheduleNotificationsForMassSchedules = async (
  schedules: MassSchedule[],
  shouldContinue: () => boolean = () => true,
): Promise<void> => {
  // Suspensões consideradas neste agendamento (os lembretes antigos já foram
  // cancelados por quem chamou): base da comparação na próxima recarga
  lastSuspensionsSignature = massSuspensionsSignature(schedules);

  const settings = await loadNotificationSettings();

  if (!settings.enabled || !settings.eventReminders) {
    return;
  }

  // Janela dos avulsos (semanal com suspensão) conforme o que já está agendado
  const withSuspensions = schedules.filter(
    (s) => !(s.isSpecial && s.specialDate) && !ehMensal(s) && suspensoesDe(s).length > 0,
  ).length;
  const alreadyScheduled = (await getScheduledNotifications()).length;
  const perSchedule = weeklyRemindersBudget(alreadyScheduled, schedules.length - withSuspensions, withSuspensions);

  for (const schedule of schedules) {
    if (!shouldContinue()) return;
    await scheduleMassScheduleNotification(schedule, settings.reminderTime, perSchedule);
  }
};
