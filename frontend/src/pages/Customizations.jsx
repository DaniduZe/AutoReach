import React, { useEffect, useMemo, useRef, useState } from 'react';
import api from '../api';
import { useAuth } from '../context/AuthContext';

function toBoldItalic(str) {
  return Array.from(String(str ?? ''), (ch) => {
    const c = ch.codePointAt(0);
    if (c >= 0x41 && c <= 0x5a) return String.fromCodePoint(0x1d468 + (c - 0x41));
    if (c >= 0x61 && c <= 0x7a) return String.fromCodePoint(0x1d482 + (c - 0x61));
    if (c >= 0x30 && c <= 0x39) return String.fromCodePoint(0x1d7ce + (c - 0x30));
    return ch;
  }).join('');
}

export default function Customizations() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const mountedRef = useRef(true);

  const [form, setForm] = useState({
    birthdaySubject: '',
    birthdayBody: '',
    useBoldItalicName: true,
    copyMode: 'cc',
    fromName: 'Birthday Bot',
    birthdaySendTime: '00:00',
    birthdayCronEnabled: true
  });
  const [defaults, setDefaults] = useState(null);
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState(null);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [settingsRes, logsRes] = await Promise.all([
        api.get('/settings'),
        api.get('/settings/logs')
      ]);
      if (!mountedRef.current) return;
      const s = settingsRes.data;
      setForm({
        birthdaySubject: s.birthdaySubject || '',
        birthdayBody: s.birthdayBody || '',
        useBoldItalicName: Boolean(s.useBoldItalicName),
        copyMode: s.copyMode || 'cc',
        fromName: s.fromName || 'Birthday Bot',
        birthdaySendTime: s.birthdaySendTime || '00:00',
        birthdayCronEnabled: Boolean(s.birthdayCronEnabled)
      });
      setDefaults(s.defaults || null);
      setLogs(Array.isArray(logsRes.data) ? logsRes.data : []);
    } catch (e) {
      if (!mountedRef.current) return;
      setBanner({
        type: 'error',
        text: e?.response?.data?.message || e.message || 'Failed to load customizations.'
      });
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    loadAll();
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshLogs = async () => {
    try {
      const res = await api.get('/settings/logs');
      if (mountedRef.current) {
        setLogs(Array.isArray(res.data) ? res.data : []);
      }
    } catch (e) {
      if (mountedRef.current) {
        setBanner({
          type: 'error',
          text: 'Failed to refresh logs: ' + (e?.response?.data?.message || e.message)
        });
      }
    }
  };

  const preview = useMemo(() => {
    const sampleName = 'Danidu Sennath';
    const bodyName = form.useBoldItalicName ? toBoldItalic(sampleName) : sampleName;
    return {
      subject: (form.birthdaySubject || '')
        .replace(/\{\{name\}\}/g, () => sampleName)
        .replace(/\{\{fullName\}\}/g, () => sampleName),
      body: (form.birthdayBody || '')
        .replace(/\{\{name\}\}/g, () => bodyName)
        .replace(/\{\{fullName\}\}/g, () => sampleName)
    };
  }, [form.birthdaySubject, form.birthdayBody, form.useBoldItalicName]);

  const onSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setBanner(null);
    try {
      const res = await api.put('/settings', form);
      const s = res.data;
      setForm({
        birthdaySubject: s.birthdaySubject,
        birthdayBody: s.birthdayBody,
        useBoldItalicName: Boolean(s.useBoldItalicName),
        copyMode: s.copyMode,
        fromName: s.fromName,
        birthdaySendTime: s.birthdaySendTime,
        birthdayCronEnabled: Boolean(s.birthdayCronEnabled)
      });
      setBanner({ type: 'success', text: 'Customizations saved and scheduler updated.' });
    } catch (err) {
      setBanner({
        type: 'error',
        text: err?.response?.data?.message || err.message || 'Failed to save customizations.'
      });
    } finally {
      setSaving(false);
    }
  };

  const onResetDefaults = () => {
    if (!defaults) return;
    setForm({
      birthdaySubject: defaults.birthdaySubject,
      birthdayBody: defaults.birthdayBody,
      useBoldItalicName: defaults.useBoldItalicName,
      copyMode: defaults.copyMode,
      fromName: defaults.fromName,
      birthdaySendTime: defaults.birthdaySendTime,
      birthdayCronEnabled: defaults.birthdayCronEnabled
    });
    setBanner({
      type: 'success',
      text: 'Defaults loaded into the form. Save changes to apply.'
    });
  };

  if (loading) {
    return (
      <div className="panel empty-box" role="status" aria-busy="true">
        <p className="muted-text">Loading customizations…</p>
      </div>
    );
  }

  return (
    <section aria-label="Customizations">
      <div className="page-topbar">
        <div className="page-title-block">
          <h1>Customizations</h1>
          <span className="page-subcount">
            Birthday template · {form.copyMode.toUpperCase()} copy · {form.birthdaySendTime} Asia/Colombo
          </span>
        </div>
      </div>

      {banner && (
        <div
          className={`alert ${banner.type === 'error' ? 'alert-error' : 'alert-success'}`}
          role={banner.type === 'error' ? 'alert' : 'status'}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            className="banner-close"
            onClick={() => setBanner(null)}
            aria-label="Dismiss notification"
          >
            ×
          </button>
        </div>
      )}

      <div className="custom-split">
        <form onSubmit={onSave} className="panel panel-pad stack-form">
          <h2 className="panel-heading">Email Template &amp; Schedule</h2>

          <div className="field">
            <label htmlFor="cust-subject">Birthday Email Subject</label>
            <span className="field-hint">
              Placeholders: <code>{'{{name}}'}</code>, <code>{'{{fullName}}'}</code>
            </span>
            <input
              id="cust-subject"
              value={form.birthdaySubject}
              onChange={(e) => setForm({ ...form, birthdaySubject: e.target.value })}
              disabled={!isAdmin}
              required
            />
            <span className="error-msg">Subject cannot be empty.</span>
          </div>

          <div className="field">
            <label htmlFor="cust-body">Birthday Email Body</label>
            <textarea
              id="cust-body"
              rows={11}
              value={form.birthdayBody}
              onChange={(e) => setForm({ ...form, birthdayBody: e.target.value })}
              disabled={!isAdmin}
              required
            />
            <span className="error-msg">Email body cannot be empty.</span>
          </div>

          <label className="confirm-check">
            <input
              type="checkbox"
              checked={form.useBoldItalicName}
              onChange={(e) => setForm({ ...form, useBoldItalicName: e.target.checked })}
              disabled={!isAdmin}
            />
            <span>Style {'{{name}}'} in Unicode Bold Italic font (e.g. 𝑫𝒂𝒏𝒊𝒅𝒖 𝑺𝒆𝒏𝒏𝒂𝒕𝒉)</span>
          </label>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="cust-copy-mode">Copy Other Members As</label>
              <select
                id="cust-copy-mode"
                value={form.copyMode}
                onChange={(e) => setForm({ ...form, copyMode: e.target.value })}
                disabled={!isAdmin}
              >
                <option value="cc">CC (Visible to batch)</option>
                <option value="bcc">BCC (Hidden copies)</option>
                <option value="none">None (Birthday member only)</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="cust-from-name">Sender Display Name</label>
              <input
                id="cust-from-name"
                value={form.fromName}
                onChange={(e) => setForm({ ...form, fromName: e.target.value })}
                disabled={!isAdmin}
                required
              />
              <span className="error-msg">Sender display name is required.</span>
            </div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="cust-send-time">Daily Auto-Send Time (Asia/Colombo)</label>
              <input
                id="cust-send-time"
                type="time"
                value={form.birthdaySendTime}
                onChange={(e) => setForm({ ...form, birthdaySendTime: e.target.value })}
                disabled={!isAdmin}
                required
              />
            </div>

            <div className="field" style={{ alignSelf: 'end', paddingBottom: 8 }}>
              <label className="confirm-check">
                <input
                  type="checkbox"
                  checked={form.birthdayCronEnabled}
                  onChange={(e) => setForm({ ...form, birthdayCronEnabled: e.target.checked })}
                  disabled={!isAdmin}
                />
                <span>Enable daily automatic birthday job</span>
              </label>
            </div>
          </div>

          {isAdmin && (
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onResetDefaults}
                disabled={saving || !defaults}
              >
                Reset defaults
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          )}
        </form>

        <div className="panel panel-pad">
          <h2 className="panel-heading">Live Email Preview</h2>
          <p className="muted-text" style={{ marginBottom: 12 }}>
            Sample rendering for Danidu Sennath ({form.copyMode.toUpperCase()} copy mode)
          </p>
          <div className="preview-card">
            <div className="preview-meta">
              <div>
                <strong>From:</strong> {form.fromName || 'Birthday Bot'}
              </div>
              <div>
                <strong>Subject:</strong> {preview.subject}
              </div>
            </div>
            <pre className="preview-body">{preview.body}</pre>
          </div>
        </div>
      </div>

      <div className="panel" style={{ overflow: 'hidden' }}>
        <div
          className="modal-header"
          style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)' }}
        >
          <div>
            <h2 className="panel-heading" style={{ margin: 0 }}>
              Recent Email Send Logs ({logs.length})
            </h2>
          </div>
          <button type="button" className="btn btn-secondary" onClick={refreshLogs}>
            Refresh
          </button>
        </div>

        {logs.length === 0 ? (
          <div className="empty-box" role="status">
            <p className="muted-text">No emails have been sent or logged yet.</p>
          </div>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-labelledby="logs-table-caption"
            className="table-wrapper"
          >
            <table className="data-table">
              <caption id="logs-table-caption" className="visually-hidden">
                Recent email delivery logs
              </caption>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Type</th>
                  <th scope="col">To</th>
                  <th scope="col">Copy</th>
                  <th scope="col">Subject</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td data-label="Date" className="mono">
                      {l.sentDate || String(l.sentAt).slice(0, 10)}
                    </td>
                    <td data-label="Type">
                      {l.kind === 'special_event' ? 'Special Event' : 'Birthday'}
                    </td>
                    <th scope="row">{l.recipientTo}</th>
                    <td data-label="Copy" className="mono muted-text">
                      {l.recipientCc || '—'}
                    </td>
                    <td data-label="Subject">{l.subject}</td>
                    <td data-label="Status">
                      <span
                        className={`pill ${l.status === 'sent' ? 'pill-ready' : 'pill-danger'}`}
                        title={l.errorMessage || ''}
                      >
                        {l.status === 'sent' ? 'Sent' : 'Failed'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
