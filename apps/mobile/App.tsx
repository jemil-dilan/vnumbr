import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as SecureStore from 'expo-secure-store';

const TOKEN_KEY = 'vnumber.session';
const API_URL = process.env.EXPO_PUBLIC_API_URL ??
  `http://${Platform.OS === 'android' ? '10.0.2.2' : 'localhost'}:3000/api/v1`;

type Profile = {
  user: { id: string; name: string; email: string };
  activeCustomerId: string | null;
  memberships: Array<{ customerId: string; customer: { name: string; status: string } }>;
};
type Dashboard = {
  customer: { name: string; countryCode: string | null };
  counts: { activeNumbers: number; unreadNotifications: number };
  numbers: Array<{ phoneE164: string; capabilities: unknown; rentalPeriodEnd: string | null }>;
  recentTransactions: Array<{ id: string; amount: string; currency: string; status: string; createdAt: string }>;
};

async function api<T>(path: string, token?: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = await response.json().catch(() => ({})) as { message?: string };
  if (!response.ok) throw new ApiError(Array.isArray(payload.message) ? payload.message.join('\n') : payload.message ?? `Erreur API (${response.status})`, response.status);
  return payload as T;
}

class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export default function App() {
  return <SafeAreaProvider><VNumberApp /></SafeAreaProvider>;
}

function VNumberApp() {
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  const loadAccount = useCallback(async (sessionToken: string) => {
    const account = await api<Profile>('/auth/me', sessionToken);
    let accountDashboard: Dashboard | null = null;
    if (account.activeCustomerId) {
      accountDashboard = await api<Dashboard>('/customer/dashboard', sessionToken);
    }
    setProfile(account);
    setDashboard(accountDashboard);
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const stored = await SecureStore.getItemAsync(TOKEN_KEY);
        if (stored) {
          await loadAccount(stored);
          if (active) setToken(stored);
        }
      } catch (cause) {
        const stored = await SecureStore.getItemAsync(TOKEN_KEY);
        if (cause instanceof ApiError && cause.status === 401) {
          await SecureStore.deleteItemAsync(TOKEN_KEY);
        } else if (stored && active) {
          setToken(stored);
          setError(cause instanceof Error ? cause.message : 'Connexion au serveur impossible.');
        }
      } finally {
        if (active) setBusy(false);
      }
    })();
    return () => { active = false; };
  }, [loadAccount]);

  const signIn = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await api<{ accessToken: string; status: string }>('/auth/mobile/login', undefined, { email: email.trim(), password });
      if (result.status !== 'authenticated') {
        await api('/auth/logout', result.accessToken, {}).catch(() => undefined);
        throw new Error('Ce compte doit terminer sa configuration de sécurité sur le portail web.');
      }
      setPassword('');
      await SecureStore.setItemAsync(TOKEN_KEY, result.accessToken);
      setToken(result.accessToken);
      await loadAccount(result.accessToken);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Connexion impossible.');
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    if (!token) return;
    setBusy(true);
    try {
      await api('/auth/logout', token, {});
    } catch {
      // Clear local credentials even when the network is unavailable.
    } finally {
      await SecureStore.deleteItemAsync(TOKEN_KEY);
      setToken(null);
      setProfile(null);
      setDashboard(null);
      setBusy(false);
    }
  };

  const refresh = async () => {
    if (!token) return;
    setBusy(true);
    setError('');
    try { await loadAccount(token); }
    catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        await SecureStore.deleteItemAsync(TOKEN_KEY);
        setToken(null);
        setProfile(null);
        setDashboard(null);
      }
      setError(cause instanceof Error ? cause.message : 'Actualisation impossible.');
    }
    finally { setBusy(false); }
  };

  const chooseWorkspace = async (customerId: string) => {
    if (!token) return;
    setBusy(true);
    setError('');
    try {
      await api('/auth/select-customer', token, { customerId });
      await loadAccount(token);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Sélection impossible.');
    } finally { setBusy(false); }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="dark-content" backgroundColor="#fffdf7" />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {busy && !profile && !token ? <View style={styles.center}><ActivityIndicator color="#171717" size="large" /></View> : token && !profile ? (
          <View style={[styles.content, styles.flex, styles.center]}>
            <Text style={styles.brand}>VNumber</Text>
            <Notice text={error || 'Impossible de charger votre compte pour le moment.'} />
            <Pressable onPress={refresh} style={styles.primaryButton}><Text style={styles.primaryButtonText}>Réessayer</Text></Pressable>
            <Pressable onPress={signOut} style={styles.secondaryButton}><Text style={styles.secondaryButtonText}>Se déconnecter</Text></Pressable>
          </View>
        ) : token && profile ? (
          <ScrollView contentContainerStyle={styles.content}>
            <View style={styles.header}>
              <View><Text style={styles.brand}>VNumber</Text><Text style={styles.eyebrow}>ESPACE CLIENT</Text></View>
              <Pressable onPress={refresh} accessibilityRole="button" style={styles.roundButton}><Text style={styles.roundButtonText}>↻</Text></Pressable>
            </View>
            <Text style={styles.greeting}>Bonjour, {profile.user.name.split(' ')[0]}</Text>
            <Text style={styles.muted}>{profile.user.email}</Text>
            {error ? <Notice text={error} /> : null}
            {dashboard ? <>
              <View style={styles.workspace}><Text style={styles.eyebrow}>ESPACE ACTIF</Text><Text style={styles.workspaceName}>{dashboard.customer.name}</Text></View>
              <Text style={styles.sectionTitle}>Votre activité</Text>
              <View style={styles.metrics}>
                <Metric value={dashboard.counts.activeNumbers} label="Numéros actifs" />
                <Metric value={dashboard.counts.unreadNotifications} label="Notifications" />
              </View>
              <Text style={styles.sectionTitle}>Mes numéros</Text>
              {dashboard.numbers.length ? dashboard.numbers.map((number) => <View key={number.phoneE164} style={styles.numberCard}>
                <Text style={styles.number}>{number.phoneE164}</Text>
                <Text style={styles.muted}>{Array.isArray(number.capabilities) ? number.capabilities.filter((item): item is string => typeof item === 'string').join(' · ') || 'Aucune capacité déclarée' : 'Aucune capacité déclarée'}</Text>
              </View>) : <Text style={styles.empty}>Aucun numéro actif dans cet espace.</Text>}
              <Text style={styles.sectionTitle}>Dernières opérations</Text>
              {dashboard.recentTransactions.length ? dashboard.recentTransactions.map((item) => <View key={item.id} style={styles.row}>
                <Text style={styles.rowLabel}>{item.status}</Text><Text style={styles.rowValue}>{item.amount} {item.currency}</Text>
              </View>) : <Text style={styles.empty}>Aucune opération enregistrée.</Text>}
            </> : profile.memberships.some((membership) => membership.customer.status === 'ACTIVE') ? <>
              <Text style={styles.sectionTitle}>Choisir un espace</Text>
              {profile.memberships.filter((membership) => membership.customer.status === 'ACTIVE').map((membership) => (
                <Pressable key={membership.customerId} onPress={() => chooseWorkspace(membership.customerId)} style={styles.numberCard}>
                  <Text style={styles.number}>{membership.customer.name}</Text>
                  <Text style={styles.muted}>Ouvrir cet espace</Text>
                </Pressable>
              ))}
              {error ? <Notice text={error} /> : null}
            </> : <Notice text="Aucun espace client actif n’est associé à cette session. Contactez l’assistance depuis le portail web." />}
            <Pressable onPress={signOut} style={styles.secondaryButton}><Text style={styles.secondaryButtonText}>Se déconnecter</Text></Pressable>
          </ScrollView>
        ) : (
          <ScrollView contentContainerStyle={[styles.content, styles.loginContent]} keyboardShouldPersistTaps="handled">
            <View style={styles.logoMark}><Text style={styles.logoGlyph}>V</Text></View>
            <Text style={styles.brand}>VNumber</Text>
            <Text style={styles.subtitle}>Connectez-vous à votre espace de communication.</Text>
            {error ? <Notice text={error} /> : null}
            <Text style={styles.label}>Adresse e-mail</Text>
            <TextInput value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" placeholder="nom@exemple.com" placeholderTextColor="#98948a" style={styles.input} accessibilityLabel="Adresse e-mail" />
            <Text style={styles.label}>Mot de passe</Text>
            <TextInput value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" placeholder="Votre mot de passe" placeholderTextColor="#98948a" style={styles.input} accessibilityLabel="Mot de passe" onSubmitEditing={signIn} />
            <Pressable onPress={signIn} disabled={busy || !email.trim() || !password} style={[styles.primaryButton, (busy || !email.trim() || !password) && styles.disabled]}>
              {busy ? <ActivityIndicator color="#171717" /> : <Text style={styles.primaryButtonText}>Se connecter</Text>}
            </Pressable>
            <Text style={styles.loginFootnote}>La vérification d’adresse e-mail et la récupération du mot de passe sont disponibles depuis le lien reçu par e-mail ou le portail web.</Text>
          </ScrollView>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Metric({ value, label }: { value: number; label: string }) {
  return <View style={styles.metric}><Text style={styles.metricValue}>{value}</Text><Text style={styles.metricLabel}>{label}</Text></View>;
}

function Notice({ text }: { text: string }) {
  return <View style={styles.notice}><Text style={styles.noticeText}>{text}</Text></View>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#fffdf7' }, flex: { flex: 1 },
  content: { paddingHorizontal: 22, paddingTop: 18, paddingBottom: 40 }, loginContent: { flexGrow: 1, justifyContent: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 30 },
  brand: { fontSize: 26, lineHeight: 32, fontWeight: '800', color: '#171717', letterSpacing: -0.8 },
  eyebrow: { fontSize: 10, fontWeight: '800', color: '#77736a', letterSpacing: 1.4, marginTop: 3 },
  roundButton: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#f4f0e5', alignItems: 'center', justifyContent: 'center' },
  roundButtonText: { fontSize: 25, color: '#171717' }, greeting: { fontSize: 26, color: '#171717', fontWeight: '700', marginBottom: 5 },
  muted: { color: '#77736a', fontSize: 13 }, workspace: { backgroundColor: '#ffd230', borderRadius: 22, padding: 20, marginTop: 26, marginBottom: 24 },
  workspaceName: { fontSize: 22, fontWeight: '800', color: '#171717', marginTop: 8 }, sectionTitle: { fontSize: 18, fontWeight: '800', color: '#171717', marginTop: 20, marginBottom: 12 },
  metrics: { flexDirection: 'row', gap: 9 }, metric: { flex: 1, backgroundColor: '#fff', borderColor: '#eee9dd', borderWidth: 1, borderRadius: 17, padding: 13 },
  metricValue: { fontWeight: '800', fontSize: 22, color: '#171717' }, metricLabel: { fontSize: 11, color: '#77736a', marginTop: 4 },
  numberCard: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#eee9dd', borderRadius: 16, padding: 16, marginBottom: 9 },
  number: { fontSize: 18, fontWeight: '700', color: '#171717', marginBottom: 5 }, empty: { color: '#77736a', backgroundColor: '#f6f3eb', padding: 16, borderRadius: 15, lineHeight: 20 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 14, borderBottomWidth: 1, borderColor: '#eee9dd' }, rowLabel: { color: '#555148' }, rowValue: { color: '#171717', fontWeight: '700' },
  logoMark: { width: 58, height: 58, borderRadius: 19, backgroundColor: '#ffd230', alignItems: 'center', justifyContent: 'center', marginBottom: 18 }, logoGlyph: { fontSize: 34, fontWeight: '900', color: '#171717' },
  subtitle: { color: '#77736a', fontSize: 15, lineHeight: 22, marginTop: 7, marginBottom: 25 }, label: { color: '#25241f', fontWeight: '700', fontSize: 13, marginBottom: 8, marginTop: 13 },
  input: { height: 54, borderRadius: 14, borderWidth: 1, borderColor: '#e4dfd3', backgroundColor: '#fff', paddingHorizontal: 15, color: '#171717', fontSize: 15 },
  primaryButton: { height: 54, borderRadius: 16, backgroundColor: '#ffd230', alignItems: 'center', justifyContent: 'center', marginTop: 22 }, primaryButtonText: { color: '#171717', fontSize: 15, fontWeight: '800' }, disabled: { opacity: 0.55 },
  secondaryButton: { borderRadius: 15, borderWidth: 1, borderColor: '#ded8ca', padding: 15, alignItems: 'center', marginTop: 30 }, secondaryButtonText: { color: '#282720', fontWeight: '700' },
  notice: { backgroundColor: '#fff2e9', borderColor: '#f0cdb9', borderWidth: 1, padding: 13, borderRadius: 13, marginVertical: 12 }, noticeText: { color: '#713e25', fontSize: 13, lineHeight: 19 },
  loginFootnote: { color: '#888378', fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 20 },
});
