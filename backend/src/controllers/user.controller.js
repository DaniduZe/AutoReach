import User from '../models/User.js';

export async function listUsers(req, res) {
  try {
    const users = await User.find({}).sort({ createdAt: -1 });
    res.json(users);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
}

export async function getUser(req, res) {
  try {
    const { id } = req.params;
    const user = await User.findById(id);
    if (!user) return res.status(404).json({ message: 'Not found' });
    res.json(user);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
}

export async function createUser(req, res) {
  try {
    const { name, email, dob, joinedDate } = req.body;
    const pictureUrl = req.file ? `/${req.file.path}` : '';
    const user = await User.create({ name, email, dob, joinedDate: joinedDate || undefined, pictureUrl });
    res.status(201).json(user);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
}

export async function updateUser(req, res) {
  try {
    const { id } = req.params;
    const { name, email, dob, joinedDate } = req.body;
    const changes = { name, email, dob, joinedDate: joinedDate || undefined };
    if (req.file) changes.pictureUrl = `/${req.file.path}`;
    const user = await User.findByIdAndUpdate(id, changes, { new: true });
    if (!user) return res.status(404).json({ message: 'Not found' });
    res.json(user);
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
}

export async function removeUser(req, res) {
  try {
    const { id } = req.params;
    await User.findByIdAndDelete(id);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ message: e.message });
  }
}

