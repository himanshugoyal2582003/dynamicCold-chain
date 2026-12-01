import React, { useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Link, router } from 'expo-router';
import { useSession } from '../lib/session';

export default function SignupScreen() {
  const { signup } = useSession();
  const [role, setRole] = useState<'owner' | 'admin'>('owner');
  const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [adminCode, setAdminCode] = useState('');
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  async function submit() {
    setError(''); setBusy(true);
    try { await signup({ name, email, password, role, ...(role === 'admin' ? { adminCode } : {}) }); router.replace('/login'); }
    catch (e: any) { setError(e?.message || 'Account setup failed.'); }
    finally { setBusy(false); }
  }
  return <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}><ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
    <Text style={styles.kicker}>COLDCHAIN</Text><Text style={styles.title}>Create account</Text><Text style={styles.sub}>Set up your fleet workspace.</Text>
    <View style={styles.row}>{(['owner', 'admin'] as const).map(value => <Pressable key={value} onPress={() => setRole(value)} style={[styles.role, role === value && styles.active]}><Text style={[styles.roleLabel, role === value && styles.activeLabel]}>{value === 'owner' ? 'Fleet owner' : 'Admin'}</Text></Pressable>)}</View>
    <Field label="FULL NAME" value={name} onChangeText={setName} placeholder="Your name" />
    <Field label="EMAIL ADDRESS" value={email} onChangeText={setEmail} placeholder="you@company.com" keyboardType="email-address" autoCapitalize="none" />
    <Field label="PASSWORD (8+ CHARACTERS)" value={password} onChangeText={setPassword} placeholder="Create a password" secureTextEntry />
    {role === 'admin' && <><Field label="ADMIN SETUP CODE" value={adminCode} onChangeText={setAdminCode} placeholder="Provided by platform administrator" secureTextEntry /><Text style={styles.hint}>An admin setup code is required.</Text></>}
    {!!error && <Text style={styles.error}>{error}</Text>}
    <Pressable disabled={busy} onPress={submit} style={styles.button}>{busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>Create {role} account</Text>}</Pressable>
    <Text style={styles.footer}>Already registered? <Link href="/login" style={styles.link}>Sign in</Link></Text>
  </ScrollView></KeyboardAvoidingView>;
}

function Field(props: any) { return <View style={{ marginTop: 15 }}><Text style={styles.fieldLabel}>{props.label}</Text><TextInput {...props} style={styles.input} placeholderTextColor="#9AA19C" autoCapitalize={props.autoCapitalize || 'words'} /></View>; }
const styles = StyleSheet.create({ flex: { flex: 1, backgroundColor: '#F6F7F5' }, scroll: { flexGrow: 1, justifyContent: 'center', padding: 25, paddingVertical: 36 }, kicker: { color: '#6F7E73', letterSpacing: 2, fontSize: 11, fontWeight: '800' }, title: { color: '#182420', fontSize: 31, fontWeight: '800', marginTop: 10 }, sub: { color: '#758078', fontSize: 15, marginTop: 8, marginBottom: 20 }, row: { flexDirection: 'row', gap: 10 }, role: { flex: 1, borderWidth: 1, borderColor: '#E1E5E0', backgroundColor: '#fff', padding: 13, borderRadius: 12, alignItems: 'center' }, active: { backgroundColor: '#182420', borderColor: '#182420' }, roleLabel: { color: '#68736B', fontWeight: '700' }, activeLabel: { color: '#fff' }, fieldLabel: { color: '#6F7E73', fontSize: 10, letterSpacing: 1.2, fontWeight: '800', marginBottom: 7 }, input: { borderRadius: 12, borderWidth: 1, borderColor: '#E1E5E0', backgroundColor: '#fff', paddingHorizontal: 14, height: 51, color: '#182420' }, hint: { color: '#78817A', fontSize: 12, marginTop: 6 }, button: { backgroundColor: '#182420', borderRadius: 12, padding: 16, minHeight: 53, alignItems: 'center', justifyContent: 'center', marginTop: 22 }, buttonText: { color: '#fff', fontWeight: '800' }, error: { color: '#A44337', marginTop: 13 }, footer: { color: '#78817A', textAlign: 'center', marginTop: 20, fontSize: 13 }, link: { color: '#42644E', fontWeight: '800' } });
