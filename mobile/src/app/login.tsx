import React, { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Link, router } from 'expo-router';
import { MobileUser } from '../lib/api';
import { useSession } from '../lib/session';

const roles: { value: MobileUser['role']; label: string }[] = [
  { value: 'admin', label: 'Admin' }, { value: 'owner', label: 'Owner' }, { value: 'truckUser', label: 'Driver' },
];
export default function LoginScreen() {
  const { login } = useSession();
  const [role, setRole] = useState<MobileUser['role']>('owner');
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  async function submit() {
    if (!email.trim() || !password) { setError('Enter your email and password.'); return; }
    setBusy(true); setError('');
    try { await login(email, password, role); router.replace('/home'); }
    catch (e: any) { setError(e?.message || 'Sign in failed.'); }
    finally { setBusy(false); }
  }
  return <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      <View style={styles.brandMark}><Text style={styles.brandIcon}>C</Text></View>
      <Text style={styles.kicker}>COLDCHAIN FLEET</Text><Text style={styles.title}>Every shipment,{"\n"}at the right degree.</Text>
      <Text style={styles.subtitle}>Sign in to your fleet workspace.</Text>
      <View style={styles.roleRow}>{roles.map(item => <Pressable key={item.value} onPress={() => setRole(item.value)} style={[styles.role, role === item.value && styles.roleActive]}><Text style={[styles.roleText, role === item.value && styles.roleTextActive]}>{item.label}</Text></Pressable>)}</View>
      <Text style={styles.label}>EMAIL ADDRESS</Text><TextInput value={email} onChangeText={setEmail} placeholder="you@company.com" placeholderTextColor="#9AA19C" autoCapitalize="none" keyboardType="email-address" autoComplete="email" style={styles.input} />
      <Text style={styles.label}>PASSWORD</Text><TextInput value={password} onChangeText={setPassword} placeholder="Your password" placeholderTextColor="#9AA19C" secureTextEntry autoComplete="password" style={styles.input} onSubmitEditing={submit} />
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      <Pressable disabled={busy} style={[styles.button, busy && styles.disabled]} onPress={submit}>{busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>Sign in as {roles.find(item => item.value === role)?.label}</Text>}</Pressable>
      <Text style={styles.footer}>Drivers get accounts from their fleet owner. Owners and admins can <Link href="/signup" style={styles.link}>create an account</Link>.</Text>
    </ScrollView>
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: '#F6F7F5' }, scroll: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 25, paddingVertical: 40 },
  brandMark: { width: 48, height: 48, borderRadius: 15, backgroundColor: '#182420', alignItems: 'center', justifyContent: 'center', marginBottom: 20 }, brandIcon: { color: '#D7B36A', fontWeight: '900', fontSize: 25 },
  kicker: { color: '#6F7E73', fontSize: 11, letterSpacing: 2, fontWeight: '800' }, title: { color: '#182420', fontSize: 32, fontWeight: '800', lineHeight: 39, marginTop: 10 }, subtitle: { color: '#758078', fontSize: 15, marginTop: 9, marginBottom: 25 },
  roleRow: { flexDirection: 'row', backgroundColor: '#EBEEEA', borderRadius: 13, padding: 4, marginBottom: 25 }, role: { flex: 1, paddingVertical: 11, alignItems: 'center', borderRadius: 10 }, roleActive: { backgroundColor: '#fff', shadowColor: '#182420', shadowOpacity: 0.08, shadowRadius: 8, elevation: 2 }, roleText: { color: '#79817B', fontSize: 13, fontWeight: '700' }, roleTextActive: { color: '#182420' },
  label: { color: '#6F7E73', fontSize: 10, letterSpacing: 1.3, fontWeight: '800', marginBottom: 8, marginTop: 13 }, input: { height: 52, backgroundColor: '#fff', borderColor: '#E1E5E0', borderWidth: 1, borderRadius: 12, paddingHorizontal: 15, fontSize: 15, color: '#182420' },
  button: { backgroundColor: '#182420', padding: 16, alignItems: 'center', borderRadius: 13, marginTop: 22, minHeight: 54, justifyContent: 'center' }, buttonText: { color: '#fff', fontSize: 15, fontWeight: '700' }, disabled: { opacity: 0.65 }, error: { color: '#A44337', marginTop: 13, fontSize: 13 }, footer: { color: '#78817A', fontSize: 12, lineHeight: 19, textAlign: 'center', marginTop: 22 }, link: { color: '#42644E', fontWeight: '800' },
});
