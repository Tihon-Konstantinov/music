const { useState, useEffect, useRef } = React;

// Utility: debounce function to delay execution of a callback until
// after a specified timeout following the last call.  Useful for
// reducing API calls while the user types.
function useDebounce(value, delay) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebounced(value);
    }, delay);
    return () => {
      clearTimeout(handler);
    };
  }, [value, delay]);
  return debounced;
}

// Compute a simple fingerprint from the user agent and screen size.
// This is not robust but offers minimal duplicate detection.  The
// returned string is a SHA‑256 hash encoded in hex.
async function computeFingerprint() {
  const raw = navigator.userAgent + '|' + window.screen.width + '|' + window.screen.height;
  const encoder = new TextEncoder();
  const data = encoder.encode(raw);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  return hashHex;
}

function App() {
  const [route, setRoute] = useState(window.location.pathname);
  useEffect(() => {
    const handlePop = () => setRoute(window.location.pathname);
    window.addEventListener('popstate', handlePop);
    return () => window.removeEventListener('popstate', handlePop);
  }, []);
  if (route === '/admin') {
    return <AdminPage />;
  }
  return <SearchPage />;
}

function SearchPage() {
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebounce(query, 400);
  const [songs, setSongs] = useState([]);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [userId, setUserId] = useState(() => {
    return localStorage.getItem('playlist_userId') || null;
  });
  const [showLogin, setShowLogin] = useState(!userId);
  const [loginName, setLoginName] = useState('');

  // Fetch songs when debounced query or page changes
  useEffect(() => {
    if (!debouncedQuery) {
      setSongs([]);
      setHasMore(false);
      return;
    }
    let cancelled = false;
    async function fetchData() {
      setLoading(true);
      try {
        const resp = await fetch(`/api/search?q=${encodeURIComponent(debouncedQuery)}&page=${page}`);
        const data = await resp.json();
        if (!cancelled) {
          if (page === 1) {
            setSongs(data.results);
          } else {
            setSongs(prev => [...prev, ...data.results]);
          }
          // Determine whether there might be more results
          setHasMore(data.results.length > 0);
        }
      } catch (err) {
        console.error(err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    fetchData();
    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, page]);

  // Reset page when query changes
  useEffect(() => {
    setPage(1);
  }, [debouncedQuery]);

  // Infinite scroll: load more when near bottom
  useEffect(() => {
    function handleScroll() {
      if (loading || !hasMore) return;
      const scrollPosition = window.innerHeight + window.scrollY;
      const threshold = document.body.offsetHeight - 300;
      if (scrollPosition >= threshold) {
        setPage(p => p + 1);
      }
    }
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, [loading, hasMore]);

  // Login handler
  async function handleLogin(e) {
    e.preventDefault();
    const name = loginName.trim();
    const providerId = name || Math.random().toString(36).substring(2);
    const fingerprint = await computeFingerprint();
    try {
      const resp = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'guest', providerId, fingerprint })
      });
      const data = await resp.json();
      if (data.userId) {
        localStorage.setItem('playlist_userId', data.userId);
        setUserId(data.userId);
        setShowLogin(false);
      } else {
        alert('Ошибка входа: ' + (data.error || 'неизвестно'));
      }
    } catch (err) {
      alert('Ошибка подключения к серверу');
    }
  }

  // Vote handler
  async function voteForSong(song) {
    if (!userId) {
      setShowLogin(true);
      return;
    }
    try {
      const resp = await fetch('/api/vote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, song })
      });
      if (resp.status === 409) {
        alert('Вы уже проголосовали за эту песню');
        return;
      }
      const data = await resp.json();
      if (data.success) {
        // Update vote count locally
        setSongs(prev => prev.map(item => {
          if (item.providerId === song.providerId) {
            return { ...item, voteCount: (item.voteCount || 0) + 1 };
          }
          return item;
        }));
      }
    } catch (err) {
      console.error(err);
      alert('Ошибка при отправке голоса');
    }
  }

  return (
    <>
      <header>
        <h1>Плейлист для вечеринки</h1>
        <div className="search-bar">
          <input
            type="text"
            placeholder="Поиск песен..."
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
        </div>
      </header>
      <div className="container">
        {songs.length === 0 && debouncedQuery && !loading && <p>Ничего не найдено.</p>}
        <div className="song-grid">
          {songs.map(song => (
            <div key={song.providerId} className="song-card">
              <div>
                <h3>{song.title}</h3>
                <p>{song.artist}</p>
                {song.duration && (
                  <p>{Math.floor(song.duration / 60000)}:{String(Math.floor((song.duration % 60000) / 1000)).padStart(2, '0')}</p>
                )}
              </div>
              {song.previewUrl && (
                <audio controls src={song.previewUrl} preload="none" style={{ width: '100%', marginTop: '0.5rem' }} />
              )}
              <div className="actions">
                <button onClick={() => voteForSong(song)}>Голосовать</button>
                <span className="vote-count">Голоса: {song.voteCount || 0}</span>
              </div>
            </div>
          ))}
        </div>
        {loading && <div className="spinner"></div>}
      </div>
      {showLogin && (
        <div className="overlay">
          <div className="login-box">
            <h2>Вход</h2>
            <p>Чтобы проголосовать, пожалуйста, введите ваше имя или нажмите «Войти» для анонимного входа.</p>
            <form onSubmit={handleLogin}>
              <input
                type="text"
                value={loginName}
                onChange={e => setLoginName(e.target.value)}
                placeholder="Ваше имя (необязательно)"
              />
              <button type="submit">Войти</button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}

function AdminPage() {
  const [passwordInput, setPasswordInput] = useState('');
  const [authenticated, setAuthenticated] = useState(false);
  const [error, setError] = useState('');
  const [topSongs, setTopSongs] = useState([]);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const ADMIN_PASSWORD = 'admin123'; // change to a secure value via env in production

  function handleLogin(e) {
    e.preventDefault();
    if (passwordInput === ADMIN_PASSWORD) {
      setAuthenticated(true);
      setError('');
      fetchTop();
    } else {
      setError('Неверный пароль');
    }
  }
  async function fetchTop() {
    try {
      const params = new URLSearchParams();
      if (start) params.set('start', start);
      if (end) params.set('end', end);
      const resp = await fetch('/api/admin/top-songs?' + params.toString());
      const data = await resp.json();
      setTopSongs(data.results || []);
    } catch (err) {
      console.error(err);
    }
  }
  async function exportCsv() {
    try {
      const params = new URLSearchParams();
      if (start) params.set('start', start);
      if (end) params.set('end', end);
      const url = '/api/admin/export?' + params.toString();
      window.open(url, '_blank');
    } catch (err) {
      console.error(err);
    }
  }
  if (!authenticated) {
    return (
      <div className="container" style={{ marginTop: '2rem' }}>
        <h1>Администратор</h1>
        <form onSubmit={handleLogin}>
          <input
            type="password"
            placeholder="Пароль администратора"
            value={passwordInput}
            onChange={e => setPasswordInput(e.target.value)}
          />
          <button type="submit" style={{ marginLeft: '0.5rem' }}>Войти</button>
        </form>
        {error && <p className="error-message">{error}</p>}
      </div>
    );
  }
  return (
    <div className="container" style={{ marginTop: '2rem' }}>
      <h1>Топ песен</h1>
      <div className="admin-controls">
        <div>
          <label>С &nbsp;
            <input type="date" value={start} onChange={e => setStart(e.target.value)} />
          </label>
        </div>
        <div>
          <label>По &nbsp;
            <input type="date" value={end} onChange={e => setEnd(e.target.value)} />
          </label>
        </div>
        <button onClick={fetchTop}>Обновить</button>
        <button onClick={exportCsv}>Экспорт CSV</button>
      </div>
      <table>
        <thead>
          <tr>
            <th>Песня</th>
            <th>Исполнитель</th>
            <th>Голоса</th>
          </tr>
        </thead>
        <tbody>
          {topSongs.map(row => (
            <tr key={row.providerId}>
              <td>{row.title}</td>
              <td>{row.artist}</td>
              <td>{row.voteCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />);