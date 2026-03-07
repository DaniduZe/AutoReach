import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import api, { API_BASE } from '../api'
import { useAuth } from '../context/AuthContext'

export default function UserList() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [users, setUsers] = useState([])
  const [loading, setLoading] = useState(true)

  const load = async () => {
    setLoading(true)
    const res = await api.get('/users')
    setUsers(res.data)
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  const onDelete = async (id) => {
    if (!confirm('Delete this user?')) return;
    try {
      await api.delete(`/users/${id}`)
      await load()
    } catch (e) {
      alert('Delete failed: ' + (e?.response?.data?.message || e.message))
    }
  }

  return (
    <div>
      {loading ? <p>Loading...</p> : users.map(u => (
        <div className="card" key={u._id}>
          <img src={u.pictureUrl ? `${API_BASE}${u.pictureUrl}` : 'https://via.placeholder.com/72'} alt={u.name} />
          <div>
            <div><strong>{u.name}</strong></div>
            <div>{u.email}</div>
            <div>DOB: {new Date(u.dob).toLocaleDateString()}</div>
            {u.joinedDate && <div>Joined: {new Date(u.joinedDate).toLocaleDateString()}</div>}
          </div>
          {isAdmin && (
            <div className="actions">
              <Link to={`/edit/${u._id}`}><button>Edit</button></Link>
              <button onClick={() => onDelete(u._id)}>Delete</button>
            </div>
          )}
        </div>
      ))}
      {!loading && users.length === 0 && <p>No users yet. {isAdmin ? 'Click "+ Add User".' : ''}</p>}
    </div>
  )
}
