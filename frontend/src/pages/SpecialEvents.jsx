import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { API_BASE } from '../api';
import { useAuth } from '../context/AuthContext';
import ModalDialog from '../components/ModalDialog.jsx';

export default function SpecialEvents() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  const mountedRef = useRef(true);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState(null);

  const [previewEvent, setPreviewEvent] = useState(null);
  const [checkingId, setCheckingId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [confirmSend, setConfirmSend] = useState(null);
  const [confirmedCheck, setConfirmedCheck] = useState(false);
  const [sendingManual, setSendingManual] = useState(false);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/events');
      if (mountedRef.current) {
        setEvents(Array.isArray(res.data) ? res.data : []);
      }
    } catch (e) {
      if (mountedRef.current) {
        setError(e?.response?.data?.message || e.message || 'Failed to load special events.');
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

  const onDelete = async (ev) => {
    if (deletingId !== null || !confirm(`Delete event "${ev.title}"?`)) return;
    setDeletingId(ev.id);
    setBanner(null);
    try {
      await api.delete(`/events/${ev.id}`);
      if (!mountedRef.current) return;
      setBanner({ type: 'success', text: `Deleted event "${ev.title}".` });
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

  const onOpenManualSend = async (ev) => {
    if (checkingId !== null) return;
    setCheckingId(ev.id);
    setBanner(null);
    setConfirmedCheck(false);
    try {
      const res = await api.get(`/events/${ev.id}/send-check`);
      setConfirmSend(res.data);
    } catch (e) {
      setBanner({
        type: 'error',
        text: 'Could not check event status: ' + (e?.response?.data?.message || e.message)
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
      const res = await api.post(`/events/${confirmSend.eventId}/manual-send`, { force: true });
      setBanner({
        type: 'success',
        text: `Sent "${confirmSend.title}" to ${res.data.recipientCount} recipient(s).`
      });
      setConfirmSend(null);
      await load();
    } catch (e) {
      setBanner({
        type: 'error',
        text: 'Event send failed: ' + (e?.response?.data?.message || e.message)
      });
      setConfirmSend(null);
    } finally {
      setSendingManual(false);
    }
  };

  const recipientSummary = (ev) => {
    if (ev.recipientMode === 'all') return 'All Members';
    const count = ev.recipientEmails?.length || 0;
    return ev.recipientMode === 'selected'
      ? `${count} Selected`
      : `${count} Custom`;
  };

  const statusPillClass = (status) => {
    if (status === 'sent') return 'pill-ready';
    if (status === 'paused') return 'pill-neutral';
    return 'pill-ready';
  };

  if (loading) {
    return (
      <div className="panel empty-box" role="status" aria-busy="true">
        <p className="muted-text">Loading special events…</p>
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

  return (
    <section aria-label="Special Events">
      <div className="page-topbar">
        <div className="page-title-block">
          <h1>Special Events</h1>
          <span className="page-subcount">
            {events.length} scheduled campaign{events.length === 1 ? '' : 's'} · Asia/Colombo
          </span>
        </div>

        <div className="topbar-controls">
          {isAdmin && (
            <Link to="/events/add" className="btn btn-primary">
              New event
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

      <div className="panel" style={{ overflow: 'hidden' }}>
        {events.length === 0 ? (
          <div className="empty-box" role="status">
            <p className="muted-text">
              No special events scheduled yet. Create one for New Year, holidays, or batch notices.
            </p>
            {isAdmin && (
              <Link to="/events/add" className="btn btn-primary">
                New event
              </Link>
            )}
          </div>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-labelledby="events-table-caption"
            className="table-wrapper"
          >
            <table className="data-table">
              <caption id="events-table-caption" className="visually-hidden">
                Special events and scheduled batch announcements
              </caption>
              <thead>
                <tr>
                  <th scope="col">Event</th>
                  <th scope="col">Schedule</th>
                  <th scope="col">Recipients</th>
                  <th scope="col">Status</th>
                  <th scope="col">Flyer</th>
                  {isAdmin && <th scope="col">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => (
                  <tr key={ev.id}>
                    <th scope="row">
                      <div>{ev.title}</div>
                      <div className="muted-text" style={{ fontSize: 12, fontWeight: 400 }}>
                        {ev.subject}
                      </div>
                    </th>
                    <td data-label="Schedule" className="mono">
                      {ev.eventDate} · {ev.eventTime}
                    </td>
                    <td data-label="Recipients">
                      <span className="pill pill-neutral">{recipientSummary(ev)}</span>
                    </td>
                    <td data-label="Status">
                      <span className={`pill ${statusPillClass(ev.status)}`}>
                        {ev.status.charAt(0).toUpperCase() + ev.status.slice(1)}
                      </span>
                    </td>
                    <td data-label="Flyer">
                      {ev.flyerUrl ? (
                        <button
                          type="button"
                          className="pill pill-ready"
                          style={{ border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}
                          onClick={() => setPreviewEvent(ev)}
                        >
                          View
                        </button>
                      ) : (
                        <span className="pill pill-neutral">None</span>
                      )}
                    </td>
                    {isAdmin && (
                      <td data-label="Actions">
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn-icon-text"
                            onClick={() => onOpenManualSend(ev)}
                            disabled={checkingId !== null}
                          >
                            {checkingId === ev.id ? 'Checking…' : 'Manual Send'}
                          </button>
                          <Link
                            className="btn-icon-text"
                            to={`/events/edit/${ev.id}`}
                            style={{ textDecoration: 'none' }}
                          >
                            Edit
                          </Link>
                          <button
                            type="button"
                            className="btn-icon-text danger"
                            disabled={deletingId === ev.id}
                            onClick={() => onDelete(ev)}
                          >
                            {deletingId === ev.id ? 'Deleting…' : 'Delete'}
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ModalDialog
        open={Boolean(previewEvent)}
        onClose={() => setPreviewEvent(null)}
        titleId="event-flyer-title"
        className="modal-wide"
      >
        {previewEvent && (
          <div className="modal-inner">
            <div className="modal-header">
              <div>
                <h1 id="event-flyer-title">{previewEvent.title}</h1>
                <p className="mono muted-text">
                  {previewEvent.eventDate} · {previewEvent.eventTime}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                autoFocus
                onClick={() => setPreviewEvent(null)}
              >
                Close
              </button>
            </div>
            <img
              className="modal-flyer-img"
              src={`${API_BASE}${previewEvent.flyerUrl}`}
              alt={`${previewEvent.title} flyer`}
            />
          </div>
        )}
      </ModalDialog>

      <ModalDialog
        open={Boolean(confirmSend)}
        onClose={() => !sendingManual && setConfirmSend(null)}
        titleId="event-send-title"
        dismissible={!sendingManual}
      >
        {confirmSend && (
          <div className="modal-inner">
            <div className="modal-header">
              <div>
                <h1 id="event-send-title">Send special event now?</h1>
                <p className="muted-text">Review schedule, recipients, and warnings before sending.</p>
              </div>
            </div>

            <div className="summary-box">
              <div>
                <strong>{confirmSend.title}</strong> · {confirmSend.subject}
              </div>
              <div className="mono muted-text">
                Recipients: {confirmSend.recipientCount}
                {confirmSend.recipientsPreview?.length > 0 &&
                  ` (${confirmSend.recipientsPreview.join(', ')}${
                    confirmSend.recipientCount > confirmSend.recipientsPreview.length ? ', …' : ''
                  })`}
              </div>
            </div>

            {confirmSend.warnings && confirmSend.warnings.length > 0 ? (
              <div className="warning-box" role="alert">
                <strong>Heads up before sending</strong>
                <ul>
                  {confirmSend.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                  <li>This sends immediately and can't be undone.</li>
                </ul>
              </div>
            ) : (
              <div className="alert alert-success" style={{ marginBottom: 0 }}>
                Event is scheduled for today and ready to send.
              </div>
            )}

            <label className="confirm-check">
              <input
                type="checkbox"
                checked={confirmedCheck}
                onChange={(e) => setConfirmedCheck(e.target.checked)}
                disabled={sendingManual}
              />
              <span>I've checked the event message and recipients</span>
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
                disabled={
                  sendingManual ||
                  !confirmedCheck ||
                  confirmSend.recipientCount === 0 ||
                  confirmSend.flyerValid === false
                }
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
