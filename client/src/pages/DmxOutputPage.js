import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiFetch } from '../utils/api';

const POLL_INTERVAL_MS = 100; // Update 10 times per second

const DmxOutputPage = () => {
  const navigate = useNavigate();
  const [dmxData, setDmxData] = useState({});
  // Always a string key as returned by /api/dmx-output ("1" for sACN, "artnet_n_s_u" for Art-Net)
  const [selectedUniverse, setSelectedUniverse] = useState(null);
  const [config, setConfig] = useState(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    let cancelled = false;

    apiFetch('/api/config')
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then(data => { if (!cancelled) setConfig(data); })
      .catch(err => console.error('Failed to fetch config:', err));

    const fetchDmxOutput = () => {
      // Don't poll while the tab is hidden, and never stack requests when the server is slow
      if (document.visibilityState === 'hidden' || inFlightRef.current) return;
      inFlightRef.current = true;
      apiFetch('/api/dmx-output')
        .then(res => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        })
        .then(data => {
          if (cancelled || !data || typeof data !== 'object') return;
          setDmxData(data);
          // Keep the user's selection; only pick a default when nothing is selected
          // or the selected universe no longer exists.
          setSelectedUniverse(prev => {
            if (prev != null && Object.prototype.hasOwnProperty.call(data, prev)) return prev;
            const keys = Object.keys(data);
            return keys.length > 0 ? keys[0] : null;
          });
        })
        .catch(err => console.error('Failed to fetch DMX output:', err))
        .finally(() => { inFlightRef.current = false; });
    };

    fetchDmxOutput();
    const interval = setInterval(fetchDmxOutput, POLL_INTERVAL_MS);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') fetchDmxOutput();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  // Handle both numeric (sACN) and string (Art-Net) universe keys
  const universes = Object.keys(dmxData).sort((a, b) => {
    const aNum = Number(a);
    const bNum = Number(b);
    if (isNaN(aNum) || isNaN(bNum)) return a.localeCompare(b, undefined, { numeric: true });
    return aNum - bNum;
  });

  const currentUniverseData = (selectedUniverse != null && dmxData[selectedUniverse]) || new Array(512).fill(0);

  // Format universe label from the key itself so every option is distinguishable
  const getUniverseLabel = (univ) => {
    const artnetMatch = /^artnet_(\d+)_(\d+)_(\d+)$/.exec(String(univ));
    if (artnetMatch) {
      return `Art-Net Net:${artnetMatch[1]} Sub:${artnetMatch[2]} Univ:${artnetMatch[3]}`;
    }
    if (config?.network?.protocol === 'sacn') {
      return `sACN Universe ${univ}`;
    }
    return `Universe ${univ}`;
  };

  // Create grid of DMX values (16 columns)
  const rows = [];
  for (let i = 0; i < 512; i += 16) {
    const row = [];
    for (let j = 0; j < 16; j++) {
      const channel = i + j;
      const value = currentUniverseData[channel] || 0;
      row.push({ channel: channel + 1, value });
    }
    rows.push(row);
  }

  return (
    <div className="dmx-output-page">
      <div className="settings-header">
        <h1>DMX Output Viewer</h1>
        <button className="back-btn" onClick={() => navigate('/settings')}>
          Back
        </button>
      </div>

      <div className="card">
        <div className="form-group">
          <label>Universe</label>
          <select
            value={selectedUniverse ?? ''}
            onChange={(e) => setSelectedUniverse(e.target.value === '' ? null : e.target.value)}
          >
            {universes.length === 0 && <option value="">No universes configured</option>}
            {universes.map(univ => (
              <option key={univ} value={univ}>{getUniverseLabel(univ)}</option>
            ))}
          </select>
        </div>

        <div className="dmx-grid">
          {rows.map((row, rowIndex) => (
            <div key={rowIndex} className="dmx-grid-row">
              {row.map(cell => (
                <div
                  key={cell.channel}
                  className="dmx-grid-cell"
                  style={{
                    backgroundColor: `rgba(59, 130, 246, ${cell.value / 255})`,
                    color: cell.value > 128 ? '#000' : '#fff'
                  }}
                  title={`Channel ${cell.channel}: ${cell.value}`}
                >
                  <div className="dmx-channel">{cell.channel}</div>
                  <div className="dmx-value">{cell.value}</div>
                </div>
              ))}
            </div>
          ))}
        </div>

        <div style={{ marginTop: '16px', fontSize: '14px', color: '#9ca3af' }}>
          <p>Live DMX output values (0-255). Cells are color-coded by intensity.</p>
          <p>Updates 10 times per second.</p>
        </div>
      </div>
    </div>
  );
};

export default DmxOutputPage;
