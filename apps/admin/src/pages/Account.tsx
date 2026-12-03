import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';

export function AccountPage() {
  const { user } = useAuth();
  const [currentPassword, setCurrent] = useState('');
  const [newPassword, setNew] = useState('');
  const [confirm, setConfirm] = useState('');
  const [msg, setMsg] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirm) return setMsg({ type: 'error', text: 'As senhas novas não conferem.' });
    try {
      await api('/auth/change-password', { method: 'POST', body: { currentPassword, newPassword } });
      setMsg({ type: 'success', text: 'Senha alterada.' });
      setCurrent(''); setNew(''); setConfirm('');
    } catch (err) {
      setMsg({ type: 'error', text: (err as Error).message });
    }
  };

  return (
    <div className="stack" style={{ maxWidth: 520 }}>
      <div className="page-head"><div><h1>Minha conta</h1><p>{user?.name} · {user?.email}</p></div></div>
      <form className="card" onSubmit={submit}>
        <h2>Alterar senha</h2>
        {msg && <div className={`alert ${msg.type}`}>{msg.text}</div>}
        <div className="field"><label>Senha atual</label><input type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrent(e.target.value)} required /></div>
        <div className="field"><label>Nova senha (mín. 10 caracteres)</label><input type="password" autoComplete="new-password" minLength={10} value={newPassword} onChange={(e) => setNew(e.target.value)} required /></div>
        <div className="field"><label>Repita a nova senha</label><input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required /></div>
        <button className="primary" type="submit">Salvar nova senha</button>
      </form>
    </div>
  );
}
