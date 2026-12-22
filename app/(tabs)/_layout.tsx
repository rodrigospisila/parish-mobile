import { Tabs } from 'expo-router';
import { View } from 'react-native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useColors } from '../../src/context/ThemeContext';
import { useAuth } from '../../src/context/AuthContext';
import { canCoordinateSchedules } from '../../src/utils/pastoralCoordination';

// Mesma família de ícones das telas (FontAwesome5, cheio)
function TabBarIcon(props: { name: string; color: string }) {
  return <FontAwesome5 size={21} solid style={{ marginBottom: -3 }} {...props} />;
}

export default function TabLayout() {
  const colors = useColors();
  const { user, isAuthenticated } = useAuth();
  // Papel gestor OU coordenação de alguma pastoral (coordinatedPastoralIds do
  // backend; vice-coordenação não conta — o servidor recusaria as ações)
  const canCoordinate = canCoordinateSchedules(user);
  const isPastoralMember = !!user?.pastoralIds?.length;

  // Sem sessão a raiz "/" cairia no Início antes de o guard do layout raiz
  // levar ao login: a tela piscava e as chamadas da Início davam 401. Quem
  // navega para o login continua sendo o layout raiz (um só dono do redirect).
  if (!isAuthenticated) return <View style={{ flex: 1, backgroundColor: colors.background }} />;

  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.tabBarInactive,
        tabBarStyle: {
          backgroundColor: colors.tabBar,
          borderTopColor: colors.border,
        },
        headerStyle: {
          backgroundColor: colors.surface,
        },
        headerTintColor: colors.text,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Início',
          tabBarIcon: ({ color }) => <TabBarIcon name="home" color={color} />,
          headerShown: false,
        }}
      />
      <Tabs.Screen
        name="calendar"
        options={{
          title: 'Calendário',
          tabBarIcon: ({ color }) => <TabBarIcon name="calendar-alt" color={color} />,
          headerShown: false,
        }}
      />
      <Tabs.Screen
        name="pastorals"
        options={{
          title: 'Pastorais',
          tabBarIcon: ({ color }) => <TabBarIcon name="users" color={color} />,
          headerShown: false,
        }}
      />
      <Tabs.Screen
        name="schedule"
        options={{
          title: 'Minha Escala',
          // Rótulo curto: com 6 abas em 390 px "Minha Escala" e "Coordenação" eram cortados
          tabBarLabel: 'Escala',
          tabBarAccessibilityLabel: 'Minha Escala',
          tabBarIcon: ({ color }) => <TabBarIcon name="clipboard-check" color={color} />,
          headerShown: false,
          href: isPastoralMember ? undefined : null,
        }}
      />
      <Tabs.Screen
        name="coordination"
        options={{
          title: 'Coordenação',
          tabBarLabel: 'Coordenar',
          tabBarAccessibilityLabel: 'Coordenação',
          tabBarIcon: ({ color }) => <TabBarIcon name="list-ul" color={color} />,
          headerShown: false,
          href: canCoordinate ? undefined : null,
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: 'Perfil',
          tabBarIcon: ({ color }) => <TabBarIcon name="user" color={color} />,
          headerShown: false,
        }}
      />
    </Tabs>
  );
}
