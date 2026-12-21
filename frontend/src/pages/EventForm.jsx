import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import api, { API_BASE } from '../api';

export default function EventForm() {
  const { id } = useParams();
  const nav = useNavigate();
  const fileRef = useRef();
  const objectUrlRef = useRef(null);

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    };
  }, []);

  const [form, setForm] = useState({
    title: '',
    subject: '',
    eventDate: '',
    eventTime: '00:00',
    emailBody: '',
    recipientMode: 'all',
    status: 'scheduled'
  });
  const [selectedEmails, setSelectedEmails] = useState([]);
  const [customEmailsText, setCustomEmailsText] = useState('');
  const [memberSearch, setMemberSearch] = useState('');
  const [members, setMembers] = useState([]);
  const [preview, setPreview] = useState('');
  const [removeFlyer, setRemoveFlyer] = useState(false);

  const [loadingInitial, setLoadingInitial] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoadingInitial(true);
    setError('');

    const requests = [api.get('/users')];
    if (id) requests.push(api.get(`/events/${id}`));

    Promise.all(requests)
      .then(([usersRes, eventRes]) => {
        if (!active) return;
        const loadedMembers = Array.isArray(usersRes.data) ? usersRes.data : [];
        setMembers(loadedMembers);
        if (eventRes?.data) {
          const ev = eventRes.data;
          setForm({
            title: ev.title || '',
            subject: ev.subject || '',
            eventDate: ev.eventDate || '',
            eventTime: ev.eventTime || '00:00',
            emailBody: ev.emailBody || '',
            recipientMode: ev.recipientMode || 'all',
            status: ev.status || 'scheduled'
          });
          if (ev.recipientMode === 'selected') {
            const validEmails = new Set(
              loadedMembers.map((m) => (m.email || '').trim().toLowerCase())
            );
            setSelectedEmails(
              (ev.recipientEmails || []).filter((e) =>
                validEmails.has(String(e).trim().toLowerCase())
              )
            );
          } else if (ev.recipientMode === 'custom') {
            setCustomEmailsText((ev.recipientEmails || []).join('\n'));
          }
          setPreview(ev.flyerUrl ? `${API_BASE}${ev.flyerUrl}` : '');
        }
      })
      .catch((e) => {
        if (!active) return;
        setError(e?.response?.data?.message || e.message || 'Failed to load form data.');
      })
      .finally(() => {
        if (active) setLoadingInitial(false);
      });

    return () => {
      active = false;
    };
  }, [id]);

  const filteredMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return members;
    return members.filter(
      (m) =>
        (m.name || '').toLowerCase().includes(q) ||
        (m.email || '').toLowerCase().includes(q)
    );
  }, [members, memberSearch]);

  const onChange = (e) => setForm({ ...form, [e.target.name]: e.target.value });

  const toggleMember = (email) => {
    const norm = email.trim().toLowerCase();
    setSelectedEmails((prev) =>
      prev.includes(norm) ? prev.filter((e) => e !== norm) : [...prev, norm]
    );
  };

  const onFile = (e) => {
    const f = e.target.files[0];
    if (f) {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      const nextUrl = URL.createObjectURL(f);
      objectUrlRef.current = nextUrl;
      setPreview(nextUrl);
      setRemoveFlyer(false);
    }
  };

  const onRemoveFlyer = () => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    setPreview('');
    setRemoveFlyer(true);
    if (fileRef.current) fileRef.current.value = '';
  };

  const onSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('title', form.title.trim());
      fd.append('subject', form.subject.trim());
      fd.append('eventDate', form.eventDate);
      fd.append('eventTime', form.eventTime);
      fd.append('emailBody', form.emailBody);
      fd.append('recipientMode', form.recipientMode);
      fd.append('status', form.status);

      if (form.recipientMode === 'selected') {
        fd.append('recipientEmails', JSON.stringify(selectedEmails));
      } else if (form.recipientMode === 'custom') {
        fd.append('recipientEmails', customEmailsText);
      }

      if (fileRef.current?.files[0]) {
        fd.append('flyer', fileRef.current.files[0]);
      } else if (removeFlyer) {
        fd.append('removeFlyer', 'true');
      }

      if (id) {
        await api.put(`/events/${id}`, fd, {
          headers: { 'Content-Type': 'multipart/form-data' }
        });
      } else {
        await api.post('/events', fd, {
          headers: { 'Content-Type': 'multipart/form-data' }
        });
      }
      nav('/events');
    } catch (err) {
      setError(err?.response?.data?.message || err.message || 'Failed to save event.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loadingInitial) {
    return (
      <div className="panel empty-box" role="status" aria-busy="true">
        <p className="muted-text">Loading event form…</p>
      </div>
    );
  }

  return (
    <section className="panel form-panel" aria-labelledby="event-form-title">
      <div className="page-topbar" style={{ marginBottom: 16 }}>
        <div className="page-title-block">
          <h1 id="event-form-title">{id ? 'Edit special event' : 'New special event'}</h1>
        </div>
        <Link to="/events" className="btn btn-secondary">
          Back to events
        </Link>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={onSubmit} className="stack-form">
        <div className="form-grid">
          <div className="field">
            <label htmlFor="event-title">Event Name</label>
            <input
              id="event-title"
              name="title"
              value={form.title}
              onChange={onChange}
              placeholder="e.g. Happy New Year 2027"
              required
            />
            <span className="error-msg">Enter an event name.</span>
          </div>

          <div className="field">
            <label htmlFor="event-status">Status</label>
            <select id="event-status" name="status" value={form.status} onChange={onChange}>
              <option value="scheduled">Scheduled (Auto-send at date &amp; time)</option>
              <option value="paused">Paused (Manual send only)</option>
              {id && <option value="sent">Sent</option>}
            </select>
          </div>
        </div>

        <div className="field">
          <label htmlFor="event-subject">Email Subject</label>
          <input
            id="event-subject"
            name="subject"
            value={form.subject}
            onChange={onChange}
            placeholder="e.g. Happy New Year from Batch 12A!"
            required
          />
          <span className="error-msg">Enter an email subject.</span>
        </div>

        <div className="form-grid">
          <div className="field">
            <label htmlFor="event-date">Send Date</label>
            <input
              id="event-date"
              type="date"
              name="eventDate"
              value={form.eventDate}
              onChange={onChange}
              required
            />
            <span className="error-msg">Choose a send date.</span>
          </div>

          <div className="field">
            <label htmlFor="event-time">Send Time (Asia/Colombo)</label>
            <input
              id="event-time"
              type="time"
              name="eventTime"
              value={form.eventTime}
              onChange={onChange}
              required
            />
            <span className="error-msg">Choose a send time.</span>
          </div>
        </div>

        <div className="field">
          <label>Who to Send</label>
          <div className="radio-row" role="radiogroup" aria-label="Recipient selection mode">
            <label className="radio-pill">
              <input
                type="radio"
                name="recipientMode"
                value="all"
                checked={form.recipientMode === 'all'}
                onChange={onChange}
              />
              <span>All Members ({members.length})</span>
            </label>
            <label className="radio-pill">
              <input
                type="radio"
                name="recipientMode"
                value="selected"
                checked={form.recipientMode === 'selected'}
                onChange={onChange}
              />
              <span>Selected Members</span>
            </label>
            <label className="radio-pill">
              <input
                type="radio"
                name="recipientMode"
                value="custom"
                checked={form.recipientMode === 'custom'}
                onChange={onChange}
              />
              <span>Custom Emails</span>
            </label>
          </div>

          {form.recipientMode === 'selected' && (
            <div className="picker-box">
              <div className="picker-toolbar">
                <input
                  type="search"
                  placeholder="Filter members…"
                  value={memberSearch}
                  onChange={(e) => setMemberSearch(e.target.value)}
                  aria-label="Filter selectable members"
                />
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() =>
                    setSelectedEmails(members.map((m) => m.email.trim().toLowerCase()))
                  }
                >
                  Select All
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setSelectedEmails([])}
                >
                  Clear ({selectedEmails.length})
                </button>
              </div>
              <div className="picker-list">
                {filteredMembers.map((m) => {
                  const norm = m.email.trim().toLowerCase();
                  return (
                    <label key={m.id} className="picker-item">
                      <input
                        type="checkbox"
                        checked={selectedEmails.includes(norm)}
                        onChange={() => toggleMember(m.email)}
                      />
                      <span>
                        {m.serialNo != null ? `#${String(m.serialNo).padStart(2, '0')} ` : ''}
                        {m.name} <small className="muted-text">({m.email})</small>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {form.recipientMode === 'custom' && (
            <textarea
              id="event-custom-emails"
              rows={3}
              value={customEmailsText}
              onChange={(e) => setCustomEmailsText(e.target.value)}
              placeholder="Enter email addresses separated by commas or new lines"
            />
          )}
        </div>

        <div className="field">
          <label htmlFor="event-body">Email Body</label>
          <textarea
            id="event-body"
            name="emailBody"
            rows={7}
            value={form.emailBody}
            onChange={onChange}
            placeholder="Write the special event email message…"
            required
          />
          <span className="error-msg">Email body cannot be empty.</span>
        </div>

        <div className="field">
          <label htmlFor="event-flyer">Event Flyer (PNG/JPEG/WebP, optional)</label>
          <input
            id="event-flyer"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            ref={fileRef}
            onChange={onFile}
          />
          {preview && (
            <div style={{ marginTop: 6 }}>
              <img src={preview} alt="Event flyer preview" className="flyer-preview-img" />
              <div style={{ marginTop: 8 }}>
                <button type="button" className="btn btn-secondary" onClick={onRemoveFlyer}>
                  Remove Flyer
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="modal-actions">
          <Link to="/events" className="btn btn-secondary">
            Cancel
          </Link>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? 'Saving…' : id ? 'Update event' : 'Create event'}
          </button>
        </div>
      </form>
    </section>
  );
}
