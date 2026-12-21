import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import api, { API_BASE } from '../api';

export default function UserForm() {
  const { id } = useParams();
  const nav = useNavigate();
  const [form, setForm] = useState({
    serialNo: '',
    name: '',
    fullName: '',
    email: '',
    dob: ''
  });
  const [preview, setPreview] = useState('');
  const [loadingInitial, setLoadingInitial] = useState(Boolean(id));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef();
  const objectUrlRef = useRef(null);

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    };
  }, []);

  useEffect(() => {
    if (!id) return;
    let active = true;
    setLoadingInitial(true);
    setError('');
    api
      .get(`/users/${id}`)
      .then((res) => {
        if (!active) return;
        const u = res.data;
        setForm({
          serialNo: u.serialNo != null ? String(u.serialNo) : '',
          name: u.name || '',
          fullName: u.fullName || '',
          email: u.email || '',
          dob: u.dob ? String(u.dob).slice(0, 10) : ''
        });
        const imgUrl = u.flyerUrl || u.pictureUrl;
        setPreview(imgUrl ? `${API_BASE}${imgUrl}` : '');
      })
      .catch((e) => {
        if (!active) return;
        setError(e?.response?.data?.message || e.message || 'Failed to load member.');
      })
      .finally(() => {
        if (active) setLoadingInitial(false);
      });
    return () => {
      active = false;
    };
  }, [id]);

  const onChange = (e) => setForm({ ...form, [e.target.name]: e.target.value });

  const onSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('name', form.name.trim());
      fd.append('fullName', form.fullName.trim());
      fd.append('email', form.email.trim());
      fd.append('dob', form.dob);
      fd.append('serialNo', form.serialNo);
      if (fileRef.current?.files[0]) fd.append('flyer', fileRef.current.files[0]);

      if (id) {
        await api.put(`/users/${id}`, fd, {
          headers: { 'Content-Type': 'multipart/form-data' }
        });
      } else {
        await api.post('/users', fd, {
          headers: { 'Content-Type': 'multipart/form-data' }
        });
      }
      nav('/');
    } catch (err) {
      setError(err?.response?.data?.message || err.message || 'Failed to save member.');
    } finally {
      setSubmitting(false);
    }
  };

  const onFile = (e) => {
    const f = e.target.files[0];
    if (f) {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      const nextUrl = URL.createObjectURL(f);
      objectUrlRef.current = nextUrl;
      setPreview(nextUrl);
    }
  };

  if (loadingInitial) {
    return (
      <div className="panel empty-box" role="status" aria-busy="true">
        <p className="muted-text">Loading member details…</p>
      </div>
    );
  }

  return (
    <section className="panel form-panel" aria-labelledby="member-form-title">
      <div className="page-topbar" style={{ marginBottom: 16 }}>
        <div className="page-title-block">
          <h1 id="member-form-title">{id ? 'Edit member' : 'Add member'}</h1>
        </div>
        <Link to="/" className="btn btn-secondary">
          Back to members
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
            <label htmlFor="member-name">Display Name</label>
            <input
              id="member-name"
              name="name"
              value={form.name}
              onChange={onChange}
              placeholder="e.g. Danidu Sennath"
              required
            />
            <span className="error-msg">Enter a display name.</span>
          </div>

          <div className="field">
            <label htmlFor="member-serial">Serial # (optional)</label>
            <input
              id="member-serial"
              type="number"
              min="1"
              name="serialNo"
              value={form.serialNo}
              onChange={onChange}
              placeholder="e.g. 41"
            />
            <span className="error-msg">Enter a positive number.</span>
          </div>
        </div>

        <div className="field">
          <label htmlFor="member-fullname">Full Name (optional)</label>
          <input
            id="member-fullname"
            name="fullName"
            value={form.fullName}
            onChange={onChange}
            placeholder="Full name from batch list"
          />
        </div>

        <div className="form-grid">
          <div className="field">
            <label htmlFor="member-email">Email</label>
            <span id="member-email-hint" className="field-hint">
              Format: student@sltc.edu.lk
            </span>
            <input
              id="member-email"
              type="email"
              name="email"
              value={form.email}
              onChange={onChange}
              placeholder="student@sltc.edu.lk"
              aria-describedby="member-email-hint"
              required
            />
            <span className="error-msg">Enter a valid email address.</span>
          </div>

          <div className="field">
            <label htmlFor="member-dob">Date of Birth</label>
            <span id="member-dob-hint" className="field-hint">
              Month and day control the birthday schedule
            </span>
            <input
              id="member-dob"
              type="date"
              name="dob"
              value={form.dob}
              onChange={onChange}
              aria-describedby="member-dob-hint"
              required
            />
            <span className="error-msg">Select a valid date of birth.</span>
          </div>
        </div>

        <div className="field">
          <label htmlFor="member-flyer">Birthday Flyer (PNG/JPEG/WebP)</label>
          <input
            id="member-flyer"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            ref={fileRef}
            onChange={onFile}
          />
          {preview && (
            <div style={{ marginTop: 6 }}>
              <img src={preview} alt="Flyer preview" className="flyer-preview-img" />
            </div>
          )}
        </div>

        <div className="modal-actions">
          <Link to="/" className="btn btn-secondary">
            Cancel
          </Link>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? 'Saving…' : id ? 'Update member' : 'Create member'}
          </button>
        </div>
      </form>
    </section>
  );
}
