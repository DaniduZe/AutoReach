import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import dayjs from 'dayjs';
import api, { API_BASE } from '../api';
import { useAuth } from '../context/AuthContext';
import ModalDialog from './ModalDialog.jsx';

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function getColomboTodayParts() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Colombo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, Number(p.value)]));
  return { year: map.year, month: map.month, day: map.day };
}

function flyerSrc(flyerUrl) {
  if (!flyerUrl) return '';
  if (flyerUrl.startsWith('/flyers/')) {
    return `${API_BASE}/flyers/${encodeURIComponent(flyerUrl.slice('/flyers/'.length))}`;
  }
  return `${API_BASE}${flyerUrl}`;
}

function parseBirthdayMeta(dob, colomboToday) {
  if (!dob) return { iso: '-', shortDate: '-', month: null, day: null, daysUntil: Infinity };
  const iso = String(dob).slice(0, 10);
  const parts = iso.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    return { iso, shortDate: iso, month: null, day: null, daysUntil: Infinity };
  }
  const [, m, d] = parts;
  const shortDate = `${MONTH_NAMES[m - 1]} ${String(d).padStart(2, '0')}`;

  const todayUtc = Date.UTC(colomboToday.year, colomboToday.month - 1, colomboToday.day);
  const resolveYearDate = (yr) => {
    if (m === 2 && d === 29 && !isLeapYear(yr)) return Date.UTC(yr, 2, 1);
    return Date.UTC(yr, m - 1, d);
  };
  let nextUtc = resolveYearDate(colomboToday.year);
  if (nextUtc < todayUtc) {
    nextUtc = resolveYearDate(colomboToday.year + 1);
  }
  const daysUntil = Math.round((nextUtc - todayUtc) / 86400000);
  return { iso, shortDate, month: m, day: d, daysUntil };
}

export default function UserList() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const searchInputRef = useRef(null);
  const mountedRef = useRef(true);

  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState(null);

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all'); // 'all' | 'fortnight' | 'month' | 'upcoming'
  const [selectedDayKey, setSelectedDayKey] = useState(null); // 'MM-DD'
  const [sortBy, setSortBy] = useState('serial'); // 'serial' | 'birthday'

  const [previewUser, setPreviewUser] = useState(null);
  const [checkingId, setCheckingId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [confirmSend, setConfirmSend] = useState(null);
  const [confirmedCheck, setConfirmedCheck] = useState(false);
  const [sendingManual, setSendingManual] = useState(false);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/users');
      if (mountedRef.current) {
        setUsers(Array.isArray(res.data) ? res.data : []);
      }
    } catch (e) {
      if (mountedRef.current) {
        setError(e?.response?.data?.message || e.message || 'Failed to load members.');
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    load();
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // ⌘K / Ctrl+K shortcut to focus member search
  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const colomboToday = getColomboTodayParts();
  const currentMonth = colomboToday.month;

  const enriched = useMemo(() => {
    return users.map((u) => ({
      ...u,
      meta: parseBirthdayMeta(u.dob, colomboToday)
    }));
  }, [users, colomboToday.year, colomboToday.month, colomboToday.day]);

  const railDays = useMemo(() => {
    const todayUtc = Date.UTC(colomboToday.year, colomboToday.month - 1, colomboToday.day);
    const byDayKey = new Map();
    for (const u of enriched) {
      if (u.meta.month != null && u.meta.day != null) {
        let keyMonth = u.meta.month;
        let keyDay = u.meta.day;
        if (keyMonth === 2 && keyDay === 29 && !isLeapYear(colomboToday.year)) {
          keyMonth = 3;
          keyDay = 1;
        }
        const k = `${String(keyMonth).padStart(2, '0')}-${String(keyDay).padStart(2, '0')}`;
        const arr = byDayKey.get(k) || [];
        arr.push(u);
        byDayKey.set(k, arr);
      }
    }
    return Array.from({ length: 14 }, (_, idx) => {
      const dt = new Date(todayUtc + idx * 86400000);
      const m = dt.getUTCMonth() + 1;
      const domNum = dt.getUTCDate();
      const dowIdx = dt.getUTCDay();
      const key = `${String(m).padStart(2, '0')}-${String(domNum).padStart(2, '0')}`;
      return {
        idx,
        key,
        dow: DOW_NAMES[dowIdx],
        dom: String(domNum).padStart(2, '0'),
        month: m,
        label:
          idx === 0
            ? 'Today'
            : idx === 1
            ? 'Tomorrow'
            : `${DOW_NAMES[dowIdx]} ${String(domNum).padStart(2, '0')}`,
        isToday: idx === 0,
        members: byDayKey.get(key) || []
      };
    });
  }, [enriched, colomboToday.year, colomboToday.month, colomboToday.day]);

  const fortnightCount = useMemo(
    () => enriched.filter((u) => u.meta.daysUntil <= 13).length,
    [enriched]
  );

  const highlightTiles = useMemo(() => {
    return [...enriched]
      .filter((u) => Number.isFinite(u.meta.daysUntil))
      .sort((a, b) => a.meta.daysUntil - b.meta.daysUntil)
      .slice(0, 3)
      .map((u) => {
        let dayLabel = `${u.meta.shortDate} · In ${u.meta.daysUntil}d`;
        if (u.meta.daysUntil === 0) dayLabel = 'Today';
        else if (u.meta.daysUntil === 1) dayLabel = 'Tomorrow';
        return { user: u, dayLabel, hasFlyer: Boolean(u.flyerUrl) };
      });
  }, [enriched]);

  const visibleUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = enriched.filter((u) => {
      if (selectedDayKey) {
        const k =
          u.meta.month != null && u.meta.day != null
            ? `${String(u.meta.month).padStart(2, '0')}-${String(u.meta.day).padStart(2, '0')}`
            : '';
        if (k !== selectedDayKey) return false;
      }
      if (filter === 'fortnight' && u.meta.daysUntil > 13) return false;
      if (filter === 'month' && u.meta.month !== currentMonth) return false;
      if (filter === 'upcoming' && u.meta.daysUntil > 30) return false;
      if (!q) return true;
      const serialStr = u.serialNo != null ? `#${String(u.serialNo).padStart(2, '0')} ${u.serialNo}` : '';
      return (
        (u.name || '').toLowerCase().includes(q) ||
        (u.fullName || '').toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q) ||
        serialStr.toLowerCase().includes(q)
      );
    });

    if (sortBy === 'birthday') {
      return [...filtered].sort((a, b) => a.meta.daysUntil - b.meta.daysUntil);
    }
    return filtered;
  }, [enriched, filter, selectedDayKey, search, sortBy, currentMonth]);

  const onDelete = async (u) => {
    if (deletingId !== null || !confirm(`Delete ${u.name}?`)) return;
    setDeletingId(u.id);
    setBanner(null);
    try {
      await api.delete(`/users/${u.id}`);
      if (!mountedRef.current) return;
      setBanner({ type: 'success', text: `Deleted ${u.name}.` });
      await load();
    } catch (e) {
      if (!mountedRef.current) return;
      setBanner({
        type: 'error',
        text: 'Delete failed: ' + (e?.response?.data?.message || e.message)
      });
    } finally {
      if (mountedRef.current) setDeletingId(null);
    }
  };

  const onOpenManualSend = async (u) => {
    if (checkingId !== null) return;
    setCheckingId(u.id);
    setBanner(null);
    setConfirmedCheck(false);
    try {
      const res = await api.get(`/users/${u.id}/send-check`);
      setConfirmSend(res.data);
    } catch (e) {
      setBanner({
        type: 'error',
        text: 'Could not check send status: ' + (e?.response?.data?.message || e.message)
      });
    } finally {
      setCheckingId(null);
    }
  };

  const onConfirmManualSend = async () => {
    if (!confirmSend || !confirmedCheck) return;
    setSendingManual(true);
    setBanner(null);
    try {
      const res = await api.post(`/users/${confirmSend.userId}/manual-send`, { force: true });
      const copyText =
        res.data.copyMode === 'none' || res.data.copyCount === 0
          ? 'no copy recipients'
          : `${res.data.copyCount} members in ${res.data.copyMode.toUpperCase()}`;
      setBanner({
        type: 'success',
        text: `Sent ${confirmSend.name}'s birthday flyer to ${res.data.to} (${copyText}).`
      });
      setConfirmSend(null);
    } catch (e) {
      setBanner({
        type: 'error',
        text: 'Manual send failed: ' + (e?.response?.data?.message || e.message)
      });
      setConfirmSend(null);
    } finally {
      setSendingManual(false);
    }
  };

  if (loading) {
    return (
      <div className="panel empty-box" role="status" aria-busy="true">
        <p className="muted-text">Loading members…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="panel empty-box" role="alert">
        <p>{error}</p>
        <button type="button" className="btn btn-secondary" onClick={load}>
          Retry
        </button>
      </div>
    );
  }

  const firstRail = railDays[0];
  const lastRail = railDays[railDays.length - 1];
  const railRangeLabel = `${MONTH_NAMES[(firstRail?.month || 1) - 1]} ${firstRail?.dom || '01'} – ${
    MONTH_NAMES[(lastRail?.month || 1) - 1]
  } ${lastRail?.dom || '01'}`;

  return (
    <section aria-label="Members and flyers">
      <div className="page-topbar">
        <div className="page-title-block">
          <h1>Members &amp; Flyers</h1>
          <span className="page-subcount">
            {enriched.length} members · {fortnightCount} birthday{fortnightCount === 1 ? '' : 's'} in next 14 days
          </span>
        </div>

        <div className="topbar-controls">
          <div className="search-box">
            <input
              ref={searchInputRef}
              type="search"
              aria-label="Search members"
              placeholder="Search name, email, #..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <span className="kbd-hint" aria-hidden="true">
              ⌘K
            </span>
          </div>

          <select
            className="select-control"
            aria-label="Filter members"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setSelectedDayKey(null);
            }}
          >
            <option value="all">Filter: All ({enriched.length})</option>
            <option value="fortnight">Next 14 Days ({fortnightCount})</option>
            <option value="month">This Month ({MONTH_NAMES[currentMonth - 1]})</option>
            <option value="upcoming">Next 30 Days</option>
          </select>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setSortBy((prev) => (prev === 'serial' ? 'birthday' : 'serial'))}
          >
            Sort: {sortBy === 'serial' ? 'Serial #' : 'Upcoming'}
          </button>

          {isAdmin && (
            <Link to="/add" className="btn btn-primary">
              Add member
            </Link>
          )}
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

      <section className="panel rail-card" aria-label="Next 14 days birthdays">
        <div className="rail-header">
          <h2>Next 14 Days</h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {selectedDayKey && (
              <button
                type="button"
                className="btn btn-ghost-sm"
                onClick={() => setSelectedDayKey(null)}
              >
                Clear day filter
              </button>
            )}
            <span className="mono muted-text">{railRangeLabel}</span>
          </div>
        </div>

        <div className="rail-strip">
          {railDays.map((day) => {
            const hasBday = day.members.length > 0;
            const isSelected = selectedDayKey === day.key;
            return (
              <button
                key={day.key}
                type="button"
                disabled={!hasBday}
                className={`rail-tick ${day.isToday ? 'today' : ''} ${hasBday ? 'clickable' : ''} ${
                  isSelected ? 'active-day' : ''
                }`.trim()}
                title={
                  hasBday
                    ? `${day.label}: ${day.members.map((m) => m.name).join(', ')}`
                    : day.label
                }
                onClick={() => {
                  if (!hasBday) return;
                  setSelectedDayKey((prev) => (prev === day.key ? null : day.key));
                }}
              >
                <span className="rail-dow">{day.dow}</span>
                <span className="rail-dom">{day.dom}</span>
                <span className={`rail-dot ${hasBday ? 'has-bday' : ''}`} aria-hidden="true" />
              </button>
            );
          })}
        </div>

        {highlightTiles.length > 0 && (
          <div className="highlights-grid">
            {highlightTiles.map(({ user: u, dayLabel, hasFlyer }) => (
              <div
                key={u.id}
                className={`highlight-tile ${u.meta.daysUntil === 0 ? 'is-today' : ''} ${
                  !hasFlyer ? 'is-missing' : ''
                }`.trim()}
              >
                <span className="highlight-name">
                  {dayLabel} · {u.name}
                </span>
                <span className="highlight-status">
                  {hasFlyer ? 'Flyer ready ✓' : 'Flyer missing'}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="members-split">
        <div className="panel" style={{ overflow: 'hidden' }}>
          {visibleUsers.length === 0 ? (
            <div className="empty-box" role="status">
              <p className="muted-text">
                {users.length === 0
                  ? 'No members added yet.'
                  : 'No members match your current search or filter.'}
              </p>
              {(search || filter !== 'all' || selectedDayKey) && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    setSearch('');
                    setFilter('all');
                    setSelectedDayKey(null);
                  }}
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <div
              tabIndex={0}
              role="region"
              aria-labelledby="members-table-caption"
              className="table-wrapper"
            >
              <table className="data-table">
                <caption id="members-table-caption" className="visually-hidden">
                  Batch 12A member directory and birthday flyer status
                </caption>
                <thead>
                  <tr>
                    <th scope="col">#</th>
                    <th scope="col">Name</th>
                    <th scope="col">Birthday</th>
                    <th scope="col">Email</th>
                    <th scope="col">Flyer</th>
                    {isAdmin && <th scope="col">Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {visibleUsers.map((u) => {
                    const hasFlyer = Boolean(u.flyerUrl);
                    const serialLabel =
                      u.serialNo != null ? `#${String(u.serialNo).padStart(2, '0')}` : '—';
                    return (
                      <tr key={u.id}>
                        <td data-label="#" className="mono muted-text">
                          {serialLabel}
                        </td>
                        <th scope="row">{u.name}</th>
                        <td data-label="Birthday" className="mono">
                          <span>{u.meta.iso}</span>{' '}
                          <span className="muted-text">
                            ({u.meta.daysUntil === 0 ? 'Today' : `${u.meta.daysUntil}d`})
                          </span>
                        </td>
                        <td data-label="Email" className="muted-text">
                          {u.email}
                        </td>
                        <td data-label="Flyer">
                          {hasFlyer ? (
                            <button
                              type="button"
                              className="pill pill-ready"
                              style={{ border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}
                              onClick={() => setPreviewUser(u)}
                            >
                              Ready
                            </button>
                          ) : (
                            <span className="pill pill-missing">Missing</span>
                          )}
                        </td>
                        {isAdmin && (
                          <td data-label="Actions">
                            <div className="row-actions">
                              <button
                                type="button"
                                className="btn-icon-text"
                                onClick={() => onOpenManualSend(u)}
                                disabled={checkingId !== null || !hasFlyer}
                                title={!hasFlyer ? 'No flyer uploaded' : 'Send birthday email manually'}
                              >
                                {checkingId === u.id ? 'Checking…' : 'Manual Send'}
                              </button>
                              <Link className="btn-icon-text" to={`/edit/${u.id}`} style={{ textDecoration: 'none' }}>
                                Edit
                              </Link>
                              <button
                                type="button"
                                className="btn-icon-text danger"
                                disabled={deletingId === u.id}
                                onClick={() => onDelete(u)}
                              >
                                {deletingId === u.id ? 'Deleting…' : 'Delete'}
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <aside className="panel gallery-panel" aria-label="Flyer gallery">
          <div className="gallery-header">
            <h2>Flyer Gallery</h2>
            <span className="mono muted-text">
              {visibleUsers.filter((u) => u.flyerUrl).length} posters
            </span>
          </div>
          <div className="gallery-list">
            {visibleUsers
              .filter((u) => u.flyerUrl)
              .map((u, idx) => (
                <button
                  key={u.id}
                  type="button"
                  className={`flyer-card ${idx >= 6 ? 'flyer-card-deferred' : ''}`.trim()}
                  onClick={() => setPreviewUser(u)}
                >
                  <img
                    className="flyer-poster"
                    src={flyerSrc(u.flyerUrl)}
                    alt={`${u.name} birthday flyer`}
                    loading="lazy"
                  />
                  <div>
                    <div className="flyer-caption-name">
                      {u.serialNo != null ? `#${String(u.serialNo).padStart(2, '0')} · ` : ''}
                      {u.name}
                    </div>
                    <div className="flyer-caption-date">{u.meta.shortDate} · Ready</div>
                  </div>
                </button>
              ))}
          </div>
        </aside>
      </div>

      <ModalDialog
        open={Boolean(previewUser)}
        onClose={() => setPreviewUser(null)}
        titleId="flyer-preview-title"
        className="modal-wide"
      >
        {previewUser && (
          <div className="modal-inner">
            <div className="modal-header">
              <div>
                <h1 id="flyer-preview-title">
                  {previewUser.serialNo != null
                    ? `#${String(previewUser.serialNo).padStart(2, '0')} · `
                    : ''}
                  {previewUser.name}
                </h1>
                <p className="mono muted-text">DOB: {previewUser.meta.iso}</p>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                autoFocus
                onClick={() => setPreviewUser(null)}
              >
                Close
              </button>
            </div>
            <img
              className="modal-flyer-img"
              src={flyerSrc(previewUser.flyerUrl)}
              alt={`${previewUser.name} full birthday flyer`}
            />
          </div>
        )}
      </ModalDialog>

      <ModalDialog
        open={Boolean(confirmSend)}
        onClose={() => !sendingManual && setConfirmSend(null)}
        titleId="manual-send-title"
        dismissible={!sendingManual}
      >
        {confirmSend && (
          <div className="modal-inner">
            <div className="modal-header">
              <div>
                <h1 id="manual-send-title">Send birthday email now?</h1>
                <p className="muted-text">Review recipients and warnings before sending.</p>
              </div>
            </div>

            <div className="summary-box">
              <div>
                <strong>To:</strong> {confirmSend.name} · {confirmSend.email}
              </div>
              <div className="mono muted-text">
                Copy ({confirmSend.copyMode.toUpperCase()}):{' '}
                {confirmSend.copyMode === 'none'
                  ? 'None'
                  : `${confirmSend.copyCount} batch members`}{' '}
                · DOB: {confirmSend.dob}
              </div>
            </div>

            {confirmSend.warnings && confirmSend.warnings.length > 0 ? (
              <div className="warning-box" role="alert">
                <strong>Heads up before sending</strong>
                <ul>
                  {confirmSend.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                  <li>This sends immediately and skips the schedule. It can't be undone.</li>
                </ul>
              </div>
            ) : (
              <div className="alert alert-success" style={{ marginBottom: 0 }}>
                Today is {confirmSend.name}'s birthday and no email has been sent to them yet today.
              </div>
            )}

            <label className="confirm-check">
              <input
                type="checkbox"
                checked={confirmedCheck}
                onChange={(e) => setConfirmedCheck(e.target.checked)}
                disabled={sendingManual}
              />
              <span>I've checked the flyer preview and recipients</span>
            </label>

            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                autoFocus
                disabled={sendingManual}
                onClick={() => setConfirmSend(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={sendingManual || !confirmedCheck || !confirmSend.hasFlyer}
                onClick={onConfirmManualSend}
              >
                {sendingManual ? 'Sending…' : 'Send now'}
              </button>
            </div>
          </div>
        )}
      </ModalDialog>
    </section>
  );
}
