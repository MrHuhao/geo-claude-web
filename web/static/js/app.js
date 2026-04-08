/**
 * GEO-SEO Analyzer — Frontend
 */
let currentMode = 'audit';
let currentAuditId = null;
let fullReportText = '';

// ---- Mode Selection ----
document.querySelectorAll('.mode-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentMode = btn.dataset.mode;
  });
});

// ---- Start Analysis ----
document.getElementById('analyzeBtn').addEventListener('click', startAnalysis);
document.getElementById('urlInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') startAnalysis();
});

function startAnalysis() {
  let url = document.getElementById('urlInput').value.trim();
  if (!url) return;
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    url = 'https://' + url;
    document.getElementById('urlInput').value = url;
  }

  fullReportText = '';
  document.getElementById('reportContent').innerHTML = '';
  document.getElementById('heroSection').style.display = 'none';
  document.getElementById('dashboard').style.display = 'none';
  document.getElementById('progress').style.display = 'block';
  document.getElementById('analyzeBtn').disabled = true;
  document.getElementById('analyzingUrl').textContent = url;
  updateProgress(3, 'Connecting to Claude...');
  resetSteps();
  activateStep('fetch');

  const encodedUrl = encodeURIComponent(url);
  const evtSource = new EventSource(`/api/audit/stream?url=${encodedUrl}&mode=${currentMode}`);

  let pv = 3;
  const pInterval = setInterval(() => {
    if (pv < 88) { pv += Math.random() * 1.5; updateProgress(pv); }
  }, 4000);

  evtSource.onmessage = function(event) {
    const data = JSON.parse(event.data);
    switch (data.type) {
      case 'status':
        updateProgress(pv, data.message);
        if (data.audit_id) currentAuditId = data.audit_id;
        if (data.phase === 'processing') { doneStep('fetch'); activateStep('analyze'); }
        if (data.phase === 'retrying') updateProgress(pv, data.message);
        break;
      case 'content':
        fullReportText += data.text;
        renderReport(fullReportText);
        document.getElementById('dashboard').style.display = 'block';
        document.getElementById('reportTitle').style.display = 'block';
        document.getElementById('reportCard').style.display = 'block';
        doneStep('analyze'); activateStep('score');
        break;
      case 'scores':
        animateScores(data.scores);
        doneStep('score'); activateStep('report');
        break;
      case 'structured':
        renderStructuredReport(data);
        break;
      case 'complete':
        currentAuditId = data.audit_id;
        updateProgress(100, 'Analysis complete');
        clearInterval(pInterval);
        doneStep('report');
        document.getElementById('pillCost').textContent = `Cost: $${(data.cost_usd || 0).toFixed(2)}`;
        document.getElementById('pillDuration').textContent = `Duration: ${formatDuration(data.duration_ms)}`;
        finalizeUI();
        break;
      case 'error':
        updateProgress(pv, `Error: ${data.message}`);
        clearInterval(pInterval);
        document.getElementById('analyzeBtn').disabled = false;
        break;
      case 'done':
        evtSource.close();
        clearInterval(pInterval);
        document.getElementById('analyzeBtn').disabled = false;
        break;
    }
  };

  evtSource.onerror = function() {
    evtSource.close();
    clearInterval(pInterval);
    document.getElementById('analyzeBtn').disabled = false;
  };
}

// ---- Progress ----
function updateProgress(val, msg) {
  document.getElementById('progressBar').style.width = Math.min(val, 100) + '%';
  document.getElementById('progressPct').textContent = Math.round(Math.min(val, 100)) + '%';
  if (msg) {
    document.getElementById('progressStatus').innerHTML =
      `<span class="pulse-dot"></span><span>${escapeHtml(msg)}</span>`;
  }
}
function resetSteps() {
  document.querySelectorAll('.step').forEach(s => { s.classList.remove('active', 'done'); });
}
function activateStep(id) { document.getElementById('step-' + id)?.classList.add('active'); }
function doneStep(id) {
  const el = document.getElementById('step-' + id);
  if (el) { el.classList.remove('active'); el.classList.add('done'); }
}

// ---- Scores ----
function animateScores(scores) {
  if (!scores) return;
  const composite = scores.composite || 0;

  // Main gauge
  const circumference = 2 * Math.PI * 85;
  const offset = circumference - (composite / 100) * circumference;
  const circle = document.getElementById('gaugeCircle');
  circle.style.strokeDasharray = circumference;
  setTimeout(() => { circle.style.strokeDashoffset = offset; }, 100);

  const color = getScoreColor(composite);
  document.getElementById('gaugeStop1').setAttribute('stop-color', color);
  document.getElementById('gaugeStop2').setAttribute('stop-color', lightenColor(color));
  animateNumber('gaugeNumber', composite);

  document.getElementById('scoreVerdict').textContent = getScoreLabel(composite);
  document.getElementById('scoreVerdict').style.color = color;
  document.getElementById('scoreSummary').textContent =
    `Overall GEO readiness score based on 6 dimensions of AI search visibility analysis.`;

  document.getElementById('resultHeader').style.display = 'block';
  document.getElementById('resultUrl').textContent = document.getElementById('analyzingUrl').textContent;

  // Category cards
  const cats = [
    { id:'citability', key:'ai_citability' },
    { id:'brand', key:'brand_authority' },
    { id:'content', key:'content_eeat' },
    { id:'technical', key:'technical' },
    { id:'schema', key:'schema' },
    { id:'platform', key:'platform_optimization' },
  ];
  cats.forEach(cat => {
    const val = scores[cat.key] || 0;
    const card = document.getElementById('cat-' + cat.id);
    if (!card) return;
    const ring = card.querySelector('.cat-ring-fg');
    const num = card.querySelector('.cat-score-num');
    const c = getScoreColor(val);
    ring.style.stroke = c;
    ring.style.strokeDashoffset = 125.6 - (val / 100) * 125.6;
    num.textContent = val;
    num.style.color = c;
  });
  document.getElementById('categoryGrid').style.display = 'grid';

  // Platforms
  const platforms = scores.platforms || {};
  const icons = { 'Google AI Overviews':'🔍', 'ChatGPT':'💬', 'Perplexity':'🔮', 'Gemini':'✨', 'Bing Copilot':'🤖' };
  if (Object.keys(platforms).length > 0) {
    const container = document.getElementById('platformBars');
    container.innerHTML = '';
    for (const [name, score] of Object.entries(platforms)) {
      const row = document.createElement('div');
      row.className = 'plat-row';
      row.innerHTML = `
        <span class="plat-icon">${icons[name] || '🌐'}</span>
        <span class="plat-name">${escapeHtml(name)}</span>
        <div class="plat-bar"><div class="plat-fill" style="background:${getScoreColor(score)}">${score}</div></div>
        <span class="plat-score" style="color:${getScoreColor(score)}">${score}/100</span>
      `;
      container.appendChild(row);
      setTimeout(() => { row.querySelector('.plat-fill').style.width = score + '%'; }, 200);
    }
    document.getElementById('platformTitle').style.display = 'block';
    document.getElementById('platformCard').style.display = 'block';
  }
}

function animateNumber(id, target) {
  const el = document.getElementById(id);
  let current = 0;
  const step = Math.max(1, Math.floor(target / 40));
  const timer = setInterval(() => {
    current += step;
    if (current >= target) { current = target; clearInterval(timer); }
    el.textContent = current;
  }, 30);
}

// ---- Report ----
function renderReport(md) {
  document.getElementById('reportContent').innerHTML = markdownToHtml(md);
}

function markdownToHtml(md) {
  let h = escapeHtml(md);
  h = h.replace(/```(\w*)\n([\s\S]*?)```/g, '<pre><code>$2</code></pre>');
  h = h.replace(/`([^`]+)`/g, '<code>$1</code>');
  h = h.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  h = h.replace(/\*(.+?)\*/g, '<em>$1</em>');
  h = h.replace(/^##### (.+)$/gm, '<h5>$1</h5>');
  h = h.replace(/^#### (.+)$/gm, '<h4>$1</h4>');
  h = h.replace(/^### (.+)$/gm, '<h3>$1</h3>');
  h = h.replace(/^## (.+)$/gm, '<h2>$1</h2>');
  h = h.replace(/^# (.+)$/gm, '<h1>$1</h1>');
  h = h.replace(/^---$/gm, '<hr>');
  h = h.replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>');
  // Tables
  h = h.replace(/^\|(.+)\|$/gm, (match) => {
    const cells = match.split('|').filter(c => c.trim());
    if (cells.every(c => /^[\s\-:]+$/.test(c))) return '';
    return '<tr>' + cells.map(c => `<td>${c.trim()}</td>`).join('') + '</tr>';
  });
  h = h.replace(/((?:<tr>.*<\/tr>\n?)+)/g, '<table>$1</table>');
  h = h.replace(/^- (.+)$/gm, '<li>$1</li>');
  h = h.replace(/((?:<li>.*<\/li>\n?)+)/g, '<ul>$1</ul>');
  h = h.replace(/^\d+\. (.+)$/gm, '<li>$1</li>');
  h = h.replace(/\n\n/g, '</p><p>');
  h = '<p>' + h + '</p>';
  h = h.replace(/<p>\s*<\/p>/g, '');
  h = h.replace(/<p>\s*(<(?:h[1-5]|table|ul|ol|pre|hr|blockquote)>)/g, '$1');
  h = h.replace(/(<\/(?:h[1-5]|table|ul|ol|pre|blockquote)>)\s*<\/p>/g, '$1');
  h = h.replace(/<p>\s*<hr>\s*<\/p>/g, '<hr>');
  return h;
}

// ---- Finalize ----
function finalizeUI() {
  document.getElementById('actionsBar').style.display = 'flex';
  setTimeout(() => {
    document.getElementById('progress').style.display = 'none';
  }, 1500);
  // Try extract scores from text if not received via SSE
  const num = document.getElementById('gaugeNumber').textContent;
  if (num === '0' && fullReportText) {
    const scores = extractScoresFromText(fullReportText);
    if (scores.composite > 0) animateScores(scores);
  }
}

function extractScoresFromText(text) {
  const s = { composite:0, platforms:{} };
  let m = text.match(/(?:Composite|GEO)\s*(?:GEO\s*)?Score[:\s]*(\d+)\s*\/\s*100/i);
  if (m) s.composite = parseInt(m[1]);
  const p = {
    ai_citability: /(?:AI\s*)?Citability.*?(\d+)\s*\/\s*100/i,
    brand_authority: /Brand\s*(?:Authority)?.*?(\d+)\s*\/\s*100/i,
    content_eeat: /Content.*?(\d+)\s*\/\s*100/i,
    technical: /Technical\s*(?:Foundations?)?.*?(\d+)\s*\/\s*100/i,
    schema: /(?:Structured\s*Data|Schema).*?(\d+)\s*\/\s*100/i,
    platform_optimization: /Platform\s*(?:Optimization)?.*?(\d+)\s*\/\s*100/i,
  };
  for (const [k, rx] of Object.entries(p)) {
    m = text.match(rx);
    if (m) s[k] = parseInt(m[1]);
  }
  return s;
}

// ---- Actions ----
function downloadPdf() {
  if (currentAuditId) window.open(`/api/pdf/${currentAuditId}`, '_blank');
}
function newAudit() {
  document.getElementById('dashboard').style.display = 'none';
  document.getElementById('progress').style.display = 'none';
  document.getElementById('heroSection').style.display = 'flex';
  document.getElementById('resultHeader').style.display = 'none';
  document.getElementById('categoryGrid').style.display = 'none';
  document.getElementById('platformTitle').style.display = 'none';
  document.getElementById('platformCard').style.display = 'none';
  document.getElementById('execSummaryTitle').style.display = 'none';
  document.getElementById('execSummaryCard').style.display = 'none';
  document.getElementById('findingsTitle').style.display = 'none';
  document.getElementById('findingsContainer').style.display = 'none';
  document.getElementById('actionTitle').style.display = 'none';
  document.getElementById('actionContainer').style.display = 'none';
  document.getElementById('crawlerTitle').style.display = 'none';
  document.getElementById('crawlerCard').style.display = 'none';
  document.getElementById('reportTitle').style.display = 'none';
  document.getElementById('reportCard').style.display = 'none';
  document.getElementById('actionsBar').style.display = 'none';
  document.getElementById('urlInput').value = '';
  document.getElementById('urlInput').focus();
  document.getElementById('gaugeNumber').textContent = '0';
  fullReportText = '';
  currentAuditId = null;
}

// ---- Util ----
function getScoreColor(s) {
  if (s >= 80) return '#10b981';
  if (s >= 60) return '#3b82f6';
  if (s >= 40) return '#f59e0b';
  return '#ef4444';
}
function lightenColor(hex) {
  const r = parseInt(hex.slice(1,3),16), g = parseInt(hex.slice(3,5),16), b = parseInt(hex.slice(5,7),16);
  return `rgb(${Math.min(255,r+60)},${Math.min(255,g+60)},${Math.min(255,b+60)})`;
}
function getScoreLabel(s) {
  if (s >= 85) return 'Excellent';
  if (s >= 70) return 'Good';
  if (s >= 55) return 'Moderate';
  if (s >= 40) return 'Below Average';
  return 'Needs Attention';
}
function formatDuration(ms) {
  if (!ms) return '—';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s/60)}m ${s%60}s`;
}
function escapeHtml(t) {
  const d = document.createElement('div');
  d.textContent = t;
  return d.innerHTML;
}

// ---- Structured Report Rendering ----
function renderStructuredReport(data) {
  if (!data) return;
  renderExecSummary(data.executive_summary);
  renderFindings(data.findings);
  renderActions(data.quick_wins, data.medium_term, data.strategic);
  renderCrawlerAccess(data.crawler_access);
}

function renderExecSummary(text) {
  if (!text) return;
  const el = document.getElementById('execSummaryContent');
  el.textContent = text;
  document.getElementById('execSummaryTitle').style.display = 'block';
  document.getElementById('execSummaryCard').style.display = 'block';
}

function renderFindings(findings) {
  if (!findings || findings.length === 0) return;
  const container = document.getElementById('findingsContainer');
  container.innerHTML = '';
  findings.forEach(f => {
    const card = document.createElement('div');
    card.className = 'finding-card';
    const header = document.createElement('div');
    header.className = 'finding-header';
    const badge = document.createElement('span');
    badge.className = 'severity-badge severity-' + (f.severity || 'low');
    badge.textContent = (f.severity || 'info').toUpperCase();
    const title = document.createElement('span');
    title.className = 'finding-title';
    title.textContent = f.title || '';
    header.appendChild(badge);
    header.appendChild(title);
    const desc = document.createElement('div');
    desc.className = 'finding-desc';
    desc.textContent = f.description || '';
    card.appendChild(header);
    card.appendChild(desc);
    container.appendChild(card);
  });
  document.getElementById('findingsTitle').style.display = 'block';
  container.style.display = 'block';
}

function renderActions(quickWins, mediumTerm, strategic) {
  const hasAny = (quickWins && quickWins.length > 0) ||
                 (mediumTerm && mediumTerm.length > 0) ||
                 (strategic && strategic.length > 0);
  if (!hasAny) return;
  const container = document.getElementById('actionContainer');
  container.innerHTML = '';
  if (quickWins && quickWins.length > 0)
    container.appendChild(buildActionSection('\u26A1', 'Quick Wins', 'High impact, implement this week', 'quick', quickWins));
  if (mediumTerm && mediumTerm.length > 0)
    container.appendChild(buildActionSection('\uD83D\uDCC8', 'Medium-Term Improvements', 'Moderate effort, implement this month', 'medium', mediumTerm));
  if (strategic && strategic.length > 0)
    container.appendChild(buildActionSection('\uD83C\uDFAF', 'Strategic Initiatives', 'Long-term investment, this quarter', 'strategic', strategic));
  document.getElementById('actionTitle').style.display = 'block';
  container.style.display = 'block';
}

function buildActionSection(icon, title, subtitle, type, items) {
  const section = document.createElement('div');
  section.className = 'action-section';
  let html = '<div class="action-section-header">';
  html += '<div class="action-section-icon ' + type + '">' + icon + '</div>';
  html += '<div><div class="action-section-title">' + escapeHtml(title) + '</div>';
  html += '<div class="action-section-sub">' + escapeHtml(subtitle) + '</div></div></div>';
  items.forEach((item, i) => {
    const action = typeof item === 'string' ? item : (item.action || '');
    const impact = typeof item === 'object' ? (item.impact || '') : '';
    html += '<div class="action-item">';
    html += '<div class="action-num">' + (i + 1) + '</div>';
    html += '<div class="action-text">' + escapeHtml(action);
    if (impact) html += '<div class="action-impact">\u2192 ' + escapeHtml(impact) + '</div>';
    html += '</div></div>';
  });
  section.innerHTML = html;
  return section;
}

function renderCrawlerAccess(crawlers) {
  if (!crawlers || Object.keys(crawlers).length === 0) return;
  const table = document.getElementById('crawlerTable');
  let html = '<thead><tr><th>Crawler</th><th>Platform</th><th>Status</th><th>Recommendation</th></tr></thead><tbody>';
  for (const [name, info] of Object.entries(crawlers)) {
    const statusClass = 'status-' + (info.status || '').toLowerCase().replace(/\s+/g, '');
    html += '<tr>';
    html += '<td><strong>' + escapeHtml(name) + '</strong></td>';
    html += '<td>' + escapeHtml(info.platform || '') + '</td>';
    html += '<td><span class="' + statusClass + '">' + escapeHtml(info.status || '') + '</span></td>';
    html += '<td>' + escapeHtml(info.recommendation || '') + '</td>';
    html += '</tr>';
  }
  html += '</tbody>';
  table.innerHTML = html;
  document.getElementById('crawlerTitle').style.display = 'block';
  document.getElementById('crawlerCard').style.display = 'block';
}
