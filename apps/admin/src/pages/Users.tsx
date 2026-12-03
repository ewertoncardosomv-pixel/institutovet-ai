import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime } from '../lib/format';

interface UserRow {
  id: string; name: string; email: string; is_superadmin: boolean; is_active: boolean;
  last_login_at: string | null; created_at: string; permissions: string[];
}
interface PermissionDef { key: string; label: string }

export function UsersPage() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [perms, setPerms] = useState<PermissionDef[]>([]);
  const [editing, setEditing] = useState<UserRow | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ users: UserRow[] }>('/users').then((r) => setUsers(r.users)).catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    load();
    api<{ permissions: PermissionDef[] }>('/users/permissions').then((r) => setPerms(r.permissions)).catch(() => {});
  }, [load]);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Usuários</h1>
          <p>Cada pessoa tem suas próprias permissões. Toda alteração fica na auditoria.</p>
        </div>
        <button className="primary" onClick={() => { setEditing('new'); setNotice(null); }}>Novo usuário</button>
      </div>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      {editing && (
        <UserForm
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? null : editing}
          perms={perms}
          isSelf={editing !== 'new' && editing.id === me?.id}
          canManageSuper={!!me?.isSuperadmin}
          onCancel={() => setEditing(null)}
          onSaved={(msg) => { setEditing(null); setNotice(msg); load(); }}
        />
      )}

      <div className="card table-wrap">
        <table>
          <thead><tr><th>Nome</th><th>E-mail</th><th>Acesso</th><th>Último acesso</th><th>Situação</th><th></th></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td><strong>{u.name}</strong></td>
                <td className="text-2">{u.email}</td>
                <td className="small">{u.is_superadmin ? <span className="badge neutral">Superadministrador</span> : (
                  u.permissions.length ? u.permissions.map((p) => perms.find((x) => x.key === p)?.label ?? p).join(' · ') : <span className="muted">sem permissões</span>
                )}</td>
                <td className="text-2 small">{fmtDateTime(u.last_login_at)}</td>
                <td><span className={`badge ${u.is_active ? 'good' : 'neutral'}`}>{u.is_active ? '● Ativo' : '○ Inativo'}</span></td>
                <td><button className="small" onClick={() => { setEditing(u); setNotice(null); }}>Editar</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function UserForm({ initial, perms, isSelf, canManageSuper, onCancel, onSaved }: {
  initial: UserRow | null; perms: PermissionDef[]; isSelf: boolean; canManageSuper: boolean;
  onCancel: () => void; onSaved: (msg: string) => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [email, setEmail] = useState(initial?.email ?? '');
  const [password, setPassword] = useState('');
  const [isSuperadmin, setIsSuperadmin] = useState(initial?.is_superadmin ?? false);
  const [isActive, setIsActive] = useState(initial?.is_active ?? true);
  const [selected, setSelected] = useState<string[]>(initial?.permissions ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (k: string) => setSelected((s) => (s.includes(k) ? s.filter((x) => x !== k) : [...s, k]));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (!initial) {
        await api('/users', { method: 'POST', body: { name, email, password, isSuperadmin, permissions: selected } });
        onSaved(`Usuário ${email} criado.`);
      } else {
        await api(`/users/${initial.id}`, { method: 'PATCH', body: { name, isActive, isSuperadmin, permissions: selected } });
        if (password) await api(`/users/${initial.id}/reset-password`, { method: 'POST', body: { password } });
        onSaved(`Usuário ${initial.email} atualizado.`);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card" onSubmit={submit}>
      <h2>{initial ? `Editar ${initial.name}` : 'Novo usuário'}</h2>
      {error && <div className="alert error">{error}</div>}
      <div className="grid grid-3">
        <div className="field"><label>Nome</label><input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} /></div>
        <div className="field"><label>E-mail</label><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required disabled={!!initial} /></div>
        <div className="field">
          <label>{initial ? 'Nova senha (deixe vazio para manter)' : 'Senha inicial (mín. 10 caracteres)'}</label>
          <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required={!initial} minLength={10} />
        </div>
      </div>
      <div className="grid grid-3">
        <div>
          <label>Permissões</label>
          {perms.map((p) => (
            <label key={p.key} className="checkbox">
              <input type="checkbox" checked={isSuperadmin || selected.includes(p.key)} disabled={isSuperadmin} onChange={() => toggle(p.key)} />
              {p.label}
            </label>
          ))}
        </div>
        <div>
          <label>Acesso</label>
          <label className="checkbox">
            <input type="checkbox" checked={isSuperadmin} disabled={!canManageSuper || isSelf} onChange={(e) => setIsSuperadmin(e.target.checked)} />
            Superadministrador (todas as permissões, inclusive as futuras)
          </label>
          {initial && (
            <label className="checkbox">
              <input type="checkbox" checked={isActive} disabled={isSelf} onChange={(e) => setIsActive(e.target.checked)} />
              Conta ativa
            </label>
          )}
        </div>
      </div>
      <div className="row" style={{ marginTop: 14 }}>
        <button className="primary" type="submit" disabled={busy}>{busy ? 'Salvando…' : 'Salvar'}</button>
        <button type="button" onClick={onCancel}>Cancelar</button>
      </div>
    </form>
  );
}
