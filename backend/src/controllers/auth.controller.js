import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { pool } from '../config/pgdb.js';

const signToken = (user) =>
    jwt.sign(
        { id: user.id, username: user.username, role: user.role },
        process.env.JWT_SECRET,
        { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
    );

export async function register(req, res) {
    try {
        const { username, email, password, adminSecret } = req.body;
        if (!username || !email || !password)
            return res.status(400).json({ message: 'username, email and password are required.' });

        // Check duplicate
        const existing = await pool.query(
            'SELECT id FROM auth_users WHERE username = $1 OR email = $2',
            [username, email]
        );
        if (existing.rows.length > 0)
            return res.status(409).json({ message: 'Username or email already exists.' });

        const password_hash = await bcrypt.hash(password, 10);

        // Determine role based on secret key
        let role = 'user';
        if (adminSecret && process.env.ADMIN_SECRET && adminSecret === process.env.ADMIN_SECRET) {
            role = 'admin';
        }

        const result = await pool.query(
            'INSERT INTO auth_users (username, email, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id, username, email, role',
            [username, email, password_hash, role]
        );
        const user = result.rows[0];
        const token = signToken(user);
        res.status(201).json({ token, user: { id: user.id, username: user.username, email: user.email, role: user.role } });
    } catch (err) {
        console.error('Register error:', err.message);
        res.status(500).json({ message: 'Server error during registration.' });
    }
}

export async function login(req, res) {
    try {
        const { username, password } = req.body;
        if (!username || !password)
            return res.status(400).json({ message: 'username and password are required.' });

        const result = await pool.query(
            'SELECT * FROM auth_users WHERE username = $1',
            [username]
        );
        if (result.rows.length === 0)
            return res.status(401).json({ message: 'Invalid username or password.' });

        const user = result.rows[0];
        const valid = await bcrypt.compare(password, user.password_hash);
        if (!valid)
            return res.status(401).json({ message: 'Invalid username or password.' });

        const token = signToken(user);
        res.json({ token, user: { id: user.id, username: user.username, email: user.email, role: user.role } });
    } catch (err) {
        console.error('Login error:', err.message);
        res.status(500).json({ message: 'Server error during login.' });
    }
}
