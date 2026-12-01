'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '@/lib/auth';

export default function SignupPage() {
  const [role, setRole] = useState<'owner' | 'admin'>('owner');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [adminCode, setAdminCode] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [emailSent, setEmailSent] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('role') === 'admin') setRole('admin');
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const result = await apiFetch('/api/auth/signup', { method: 'POST', body: JSON.stringify({ name, email, password, role, ...(role === 'admin' ? { adminCode } : {}) }), redirectOnUnauthorized: false });
      setEmailSent(Boolean(result?.emailSent));
      setDone(true);
    } catch (e: any) { setError(e?.message || 'Could not create your account.'); }
    finally { setBusy(false); }
  }

  return <main className="min-h-screen flex items-center justify-center p-6" style={{ background: 'var(--color-paper)' }}>
    <section className="w-full max-w-md card p-8">
      <Link href="/" className="text-xs tracking-widest font-bold">COLDCHAIN</Link>
      <h1 className="text-2xl font-semibold mt-6 mb-2">{done ? 'Check your inbox' : 'Create your account'}</h1>
      {done ? <><p className="text-sm text-slate-600 mb-6">Your {role} account is ready. {emailSent ? 'We sent you an account access email.' : 'Email delivery is not configured, so sign in directly.'}</p><Link className="btn-primary block text-center" href={`/login?role=${role}`}>Go to sign in</Link></> : <>
        <p className="text-sm text-slate-600 mb-5">Choose the account type you need.</p>
        <div className="grid grid-cols-2 gap-2 mb-5">
          <button type="button" onClick={() => setRole('owner')} className={role === 'owner' ? 'btn-primary' : 'btn-ghost'}>Fleet owner</button>
          <button type="button" onClick={() => setRole('admin')} className={role === 'admin' ? 'btn-primary' : 'btn-ghost'}>Administrator</button>
        </div>
        <form onSubmit={submit} className="space-y-4">
          <label className="block text-xs">Full name<input className="input-field mt-1" required value={name} onChange={e => setName(e.target.value)} autoComplete="name" /></label>
          <label className="block text-xs">Email<input className="input-field mt-1" type="email" required value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" /></label>
          <label className="block text-xs">Password<input className="input-field mt-1" type="password" required minLength={8} value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" /></label>
          {role === 'admin' && <label className="block text-xs">Admin setup code<input className="input-field mt-1" required value={adminCode} onChange={e => setAdminCode(e.target.value)} autoComplete="off" /><span className="block text-slate-500 mt-1">Ask your platform administrator for the setup code.</span></label>}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <button disabled={busy} className="btn-primary w-full">{busy ? 'Creating account…' : `Create ${role} account`}</button>
        </form>
      </>}
      <p className="text-xs text-center mt-6 text-slate-600">Already have an account? <Link className="font-semibold underline" href={`/login?role=${role}`}>Sign in</Link></p>
    </section>
  </main>;
}
