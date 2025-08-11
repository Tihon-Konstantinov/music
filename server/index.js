import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import axios from 'axios';
import { connectDb, createOrGetUser, createOrGetSong, addVote, getTopSongs, getVoteCounts } from './database.js';
import { createObjectCsvStringifier } from 'csv-writer';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3001;

// Use CORS to allow requests from any origin during development.  In
// production you should restrict this to your frontend's domain.
app.use(cors({ credentials: true, origin: true }));

app.use(express.json());

// Initialize database connection once on startup
const dbPromise = connectDb();

// Simple middleware to attach the DB instance to each request
app.use(async (req, res, next) => {
  req.db = await dbPromise;
  next();
});

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

/**
 * Authentication endpoint.  This simplified implementation accepts
 * `provider` and `providerId` in the request body and returns a
 * user object.  In a real deployment you would implement VK/Telegram
 * OAuth or email/SMS verification here.  The returned userId should
 * be stored client‑side (e.g. in localStorage) and sent with each
 * subsequent request (e.g. as a header or cookie) to associate votes
 * with a user.
 */
app.post('/api/auth/login', async (req, res) => {
  const { provider, providerId, email, phone, fingerprint } = req.body;
  if (!provider || !providerId) {
    return res.status(400).json({ error: 'provider and providerId are required' });
  }
  try {
    const user = await createOrGetUser(req.db, provider, providerId, {
      email,
      phone,
      fingerprint,
      ip: req.ip
    });
    res.json({ userId: user.id });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error creating user' });
  }
});

/**
 * Search endpoint.  Performs a search against the iTunes Search API
 * (as a fallback provider) and attaches existing vote counts from
 * the local database.  Query parameters:
 *   q: search query string (required)
 *   page: optional page number (1‑based, default 1)
 *   limit: optional number of results per page (default 20)
 */
app.get('/api/search', async (req, res) => {
  const q = req.query.q;
  const page = parseInt(req.query.page || '1', 10);
  const limit = parseInt(req.query.limit || '20', 10);
  if (!q) {
    return res.status(400).json({ error: 'missing query parameter q' });
  }
  // The iTunes API uses an offset parameter.  Each page starts at
  // (page‑1)*limit.  Note that iTunes returns up to 50 results per
  // request; our limit is capped accordingly.
  const offset = (page - 1) * limit;
  try {
    const url = `https://itunes.apple.com/search`;
    const params = {
      term: q,
      entity: 'song',
      limit,
      offset
    };
    const response = await axios.get(url, { params });
    const results = response.data.results.map(item => ({
      providerId: String(item.trackId),
      title: item.trackName,
      artist: item.artistName,
      previewUrl: item.previewUrl,
      duration: item.trackTimeMillis
    }));
    // Fetch vote counts for the returned tracks
    const voteMap = await getVoteCounts(req.db, results.map(r => r.providerId));
    const enriched = results.map(r => ({
      ...r,
      voteCount: voteMap[r.providerId] || 0
    }));
    res.json({ page, limit, results: enriched });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'search failed' });
  }
});

/**
 * Vote endpoint.  Records a user's vote for a given song.  The
 * request body must include a valid userId (obtained from
 * /api/auth/login) and the song metadata.  If the song does not
 * already exist in the local database it is created first.  A
 * duplicate vote by the same user for the same song will result in
 * a 409 conflict status.
 */
app.post('/api/vote', async (req, res) => {
  const { userId, song } = req.body;
  if (!userId || !song || !song.providerId) {
    return res.status(400).json({ error: 'userId and song.providerId are required' });
  }
  try {
    // Ensure the user exists
    const user = await req.db.get('SELECT * FROM users WHERE id = ?', [userId]);
    if (!user) {
      return res.status(400).json({ error: 'invalid userId' });
    }
    // Create or fetch the song record
    const songRecord = await createOrGetSong(req.db, {
      providerId: song.providerId,
      title: song.title,
      artist: song.artist,
      previewUrl: song.previewUrl
    });
    // Attempt to record the vote
    try {
      await addVote(req.db, user.id, songRecord.id);
    } catch (err) {
      // Duplicate vote detected
      return res.status(409).json({ error: 'already voted for this song' });
    }
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'vote failed' });
  }
});

/**
 * Endpoint to retrieve the aggregated top songs.  Accepts optional
 * query parameters:
 *   start: ISO date string to include votes on or after this date
 *   end: ISO date string to include votes before this date
 * Only admin callers should hit this endpoint.  In this example
 * implementation there is no authentication check; see README for
 * instructions on protecting it with basic auth or JWT.
 */
app.get('/api/admin/top-songs', async (req, res) => {
  const { start, end } = req.query;
  try {
    const rows = await getTopSongs(req.db, start, end);
    res.json({ results: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'failed to fetch top songs' });
  }
});

/**
 * Endpoint to download the vote results as a CSV file.  Accepts the
 * same optional date range parameters as /api/admin/top-songs.  The
 * response sets the appropriate headers so the browser downloads a
 * CSV document.
 */
app.get('/api/admin/export', async (req, res) => {
  const { start, end } = req.query;
  try {
    const rows = await getTopSongs(req.db, start, end);
    const csvStringifier = createObjectCsvStringifier({
      header: [
        { id: 'providerId', title: 'Provider ID' },
        { id: 'title', title: 'Название' },
        { id: 'artist', title: 'Исполнитель' },
        { id: 'voteCount', title: 'Голоса' }
      ]
    });
    const header = csvStringifier.getHeaderString();
    const body = csvStringifier.stringifyRecords(rows);
    const csv = header + body;
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="results.csv"');
    res.send(csv);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'failed to export CSV' });
  }
});

// Serve static files from the client build if running in production
import path from 'path';
import { fileURLToPath } from 'url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientBuildPath = path.join(__dirname, '..', 'client');
app.use(express.static(clientBuildPath));
// For any other routes, serve the index.html (client SPA) so that
// routing is handled client‑side.
app.get('*', (req, res) => {
  res.sendFile(path.join(clientBuildPath, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});