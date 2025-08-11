import sqlite3 from 'sqlite3';
import { open } from 'sqlite';

// Initialize a connection to the SQLite database.  The database file
// resides in the project directory so data persists between server restarts.
export async function connectDb() {
  const db = await open({
    filename: './playlist.db',
    driver: sqlite3.Database
  });
  // Create tables if they don't exist.  The `users` table stores basic
  // information about the authenticated participants and optional
  // fingerprint/ip metadata.  The `songs` table holds unique songs,
  // indexed by a provider‑specific ID (e.g. iTunes trackId).  The `votes`
  // table records one vote per user per song and enforces uniqueness
  // through a composite unique constraint.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      provider TEXT,
      provider_id TEXT,
      email TEXT,
      phone TEXT,
      verified INTEGER DEFAULT 0,
      fingerprint TEXT,
      ip TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS songs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_id TEXT UNIQUE,
      title TEXT,
      artist TEXT,
      preview_url TEXT
    );
    CREATE TABLE IF NOT EXISTS votes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT,
      song_id INTEGER,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (song_id) REFERENCES songs(id),
      UNIQUE (user_id, song_id)
    );
  `);
  return db;
}

/**
 * Create a new user or fetch an existing one by provider and providerId.
 * If a user already exists, it is returned.  Otherwise a new user row
 * is inserted.  The `provider` field denotes the authentication
 * provider (e.g. "vk", "telegram", "email", etc.).  The `providerId`
 * should be unique for a given provider.  Optional fingerprint and
 * ip metadata is stored for duplicate detection.
 *
 * @param {object} db A connected sqlite instance
 * @param {string} provider Name of the auth provider
 * @param {string} providerId Provider specific unique id
 * @param {object} [options] Additional metadata
 * @returns {Promise<object>} The user row
 */
export async function createOrGetUser(db, provider, providerId, options = {}) {
  const { email, phone, fingerprint, ip } = options;
  const existing = await db.get(
    'SELECT * FROM users WHERE provider = ? AND provider_id = ?',
    [provider, providerId]
  );
  if (existing) return existing;
  const id = `${provider}:${providerId}`;
  await db.run(
    'INSERT INTO users (id, provider, provider_id, email, phone, fingerprint, ip, verified) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, provider, providerId, email || null, phone || null, fingerprint || null, ip || null, 1]
  );
  return await db.get('SELECT * FROM users WHERE id = ?', [id]);
}

/**
 * Insert a song into the database or return an existing record if
 * already present.  Songs are keyed by the `providerId` (e.g. the
 * external API's track ID).  When a new song is stored, its
 * title/artist/previewUrl are persisted for future queries.
 *
 * @param {object} db
 * @param {object} song { providerId, title, artist, previewUrl }
 * @returns {Promise<object>} The song row
 */
export async function createOrGetSong(db, song) {
  const { providerId, title, artist, previewUrl } = song;
  const existing = await db.get(
    'SELECT * FROM songs WHERE provider_id = ?',
    [providerId]
  );
  if (existing) return existing;
  await db.run(
    'INSERT INTO songs (provider_id, title, artist, preview_url) VALUES (?, ?, ?, ?)',
    [providerId, title, artist, previewUrl]
  );
  return await db.get('SELECT * FROM songs WHERE provider_id = ?', [providerId]);
}

/**
 * Record a vote for a given user and song.  If the user has already
 * voted for the song, this function will throw an error because of
 * the UNIQUE constraint on (user_id, song_id).  Use try/catch in
 * calling code to detect duplicate votes gracefully.
 *
 * @param {object} db
 * @param {string} userId
 * @param {number} songId
 */
export async function addVote(db, userId, songId) {
  await db.run(
    'INSERT INTO votes (user_id, song_id) VALUES (?, ?)',
    [userId, songId]
  );
}

/**
 * Return an array of objects representing the top songs ordered by
 * descending vote count.  An optional date range can be passed to
 * limit votes considered within the window.  Each returned entry
 * includes the song details along with the computed vote count.
 *
 * @param {object} db
 * @param {string} [startDate] ISO date string (inclusive)
 * @param {string} [endDate] ISO date string (exclusive)
 * @returns {Promise<Array>}
 */
export async function getTopSongs(db, startDate, endDate) {
  let query = `
    SELECT s.provider_id as providerId, s.title, s.artist, s.preview_url as previewUrl,
           COUNT(v.id) as voteCount
    FROM songs s
    LEFT JOIN votes v ON s.id = v.song_id
  `;
  const params = [];
  if (startDate || endDate) {
    query += ' WHERE 1=1';
    if (startDate) {
      query += ' AND v.timestamp >= ?';
      params.push(startDate);
    }
    if (endDate) {
      query += ' AND v.timestamp < ?';
      params.push(endDate);
    }
  }
  query += ' GROUP BY s.id ORDER BY voteCount DESC, s.title ASC';
  const rows = await db.all(query, params);
  return rows;
}

/**
 * Given an array of providerIds, return a map of vote counts keyed by
 * providerId.  This helper is used by the search endpoint to attach
 * current vote tallies to external song search results.
 *
 * @param {object} db
 * @param {string[]} providerIds
 */
export async function getVoteCounts(db, providerIds) {
  if (!providerIds.length) return {};
  const placeholders = providerIds.map(() => '?').join(',');
  const rows = await db.all(
    `SELECT s.provider_id as providerId, COUNT(v.id) as voteCount
     FROM songs s
     LEFT JOIN votes v ON s.id = v.song_id
     WHERE s.provider_id IN (${placeholders})
     GROUP BY s.provider_id`,
    providerIds
  );
  const map = {};
  for (const row of rows) {
    map[row.providerId] = row.voteCount;
  }
  return map;
}