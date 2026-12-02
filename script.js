(() => {
  'use strict';

  // Storage module: browser storage is optional, so a blocked/private context still plays.
  const Storage = (() => {
    const KEY = 'fifteen-puzzle-stats-v1';
    const read = () => {
      try {
        const value = JSON.parse(localStorage.getItem(KEY) || '{}');
        return {
          bestScore: Number.isFinite(value.bestScore) ? value.bestScore : null,
          recordMs: Number.isFinite(value.recordMs) ? value.recordMs : null,
          theme: value.theme === 'dark' ? 'dark' : 'light',
          sound: value.sound !== false
        };
      } catch (_) {
        return { bestScore: null, recordMs: null, theme: 'light', sound: true };
      }
    };
    let data = read();
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (_) { /* Storage may be unavailable. */ } };
    return {
      get: () => ({ ...data }),
      setPreference(key, value) { data[key] = value; save(); },
      record(score, timeMs) {
        if (data.bestScore === null || score > data.bestScore) data.bestScore = score;
        if (data.recordMs === null || timeMs < data.recordMs) data.recordMs = timeMs;
        save();
        return { ...data };
      }
    };
  })();

  // Sound module uses a tiny local oscillator; no downloaded audio is required.
  const Sound = (() => {
    let context = null;
    let enabled = Storage.get().sound;
    function tone(frequency, length = .055, waveform = 'sine') {
      if (!enabled) return;
      try {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return;
        context = context || new AudioContextClass();
        if (context.state === 'suspended') context.resume();
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = waveform;
        oscillator.frequency.setValueAtTime(frequency, context.currentTime);
        gain.gain.setValueAtTime(.0001, context.currentTime);
        gain.gain.exponentialRampToValueAtTime(.055, context.currentTime + .008);
        gain.gain.exponentialRampToValueAtTime(.0001, context.currentTime + length);
        oscillator.connect(gain); gain.connect(context.destination);
        oscillator.start(); oscillator.stop(context.currentTime + length + .015);
      } catch (_) { /* Audio is an enhancement only. */ }
    }
    return { move: () => tone(420), win: () => { tone(523, .14); setTimeout(() => tone(659, .16), 100); setTimeout(() => tone(784, .22), 205); }, setEnabled(value) { enabled = value; } };
  })();

  const GOAL = Array.from({ length: 16 }, (_, index) => (index + 1) % 16);
  const els = {
    board: document.getElementById('board'), emptySlot: document.getElementById('empty-slot'),
    time: document.getElementById('time-value'), timeCaption: document.getElementById('time-caption'),
    moves: document.getElementById('moves-value'), best: document.getElementById('best-score-value'),
    record: document.getElementById('record-value'), distance: document.getElementById('distance-value'),
    status: document.getElementById('game-status'), badge: document.querySelector('.board-badge'),
    pauseOverlay: document.getElementById('pause-overlay'), pauseButton: document.getElementById('pause-game'),
    pauseLabel: document.getElementById('pause-label'), restart: document.getElementById('restart-game'),
    newGame: document.getElementById('new-game'), sound: document.getElementById('sound-toggle'),
    theme: document.getElementById('theme-toggle'), rules: document.getElementById('rules-dialog'),
    win: document.getElementById('win-dialog'), confetti: document.getElementById('confetti')
  };

  const Game = {
    board: [...GOAL], startBoard: [...GOAL], moves: 0,
    elapsedMs: 0, startedAt: 0, active: false, paused: false,
    shuffling: false, finished: false, timer: null, resizeObserver: null,
    pointer: null, suppressClickUntil: 0,
    tileNodes: new Map()
  };

  const UI = (() => {
    const stored = Storage.get();
    function formatTime(ms) {
      const total = Math.floor(Math.max(0, ms) / 1000);
      const minutes = Math.floor(total / 60);
      const seconds = total % 60;
      const hours = Math.floor(minutes / 60);
      return hours ? `${String(hours).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:${String(seconds).padStart(2, '0')}` : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    }
    function scoreFor(moves, elapsedMs) {
      return Math.max(0, 10000 - moves * 24 - Math.floor(elapsedMs / 1000) * 3);
    }
    function distance(board) {
      // Manhattan distance is a lower bound on the number of tile steps still needed.
      return board.reduce((sum, tile, index) => {
        if (tile === 0) return sum;
        const goalIndex = tile - 1;
        return sum + Math.abs(Math.floor(index / 4) - Math.floor(goalIndex / 4)) + Math.abs(index % 4 - goalIndex % 4);
      }, 0);
    }
    function currentElapsed() { return Game.paused || !Game.active ? Game.elapsedMs : Game.elapsedMs + Date.now() - Game.startedAt; }
    function setMode(status, className = '') {
      els.status.textContent = status;
      els.badge.classList.remove('is-playing', 'is-paused');
      if (className) els.badge.classList.add(className);
    }
    function renderStats() {
      const elapsed = currentElapsed();
      els.time.textContent = formatTime(elapsed);
      els.timeCaption.textContent = Game.paused ? 'Clock paused' : Game.active ? 'Keep finding the flow' : Game.finished ? 'Puzzle complete' : Game.shuffling ? 'Shuffling your board…' : 'Ready when you are';
      els.moves.textContent = String(Game.moves);
      els.distance.textContent = String(distance(Game.board));
      const bests = Storage.get();
      els.best.textContent = bests.bestScore === null ? '—' : bests.bestScore.toLocaleString();
      els.record.textContent = bests.recordMs === null ? '—' : formatTime(bests.recordMs);
    }
    function layoutBoard() {
      const rect = els.board.getBoundingClientRect();
      if (!rect.width) return;
      const styles = getComputedStyle(els.board);
      const pad = parseFloat(styles.getPropertyValue('--board-pad')) || 10;
      const gap = parseFloat(styles.getPropertyValue('--tile-gap')) || 8;
      const cell = (rect.width - 2 * pad - 3 * gap) / 4;
      for (let index = 0; index < Game.board.length; index++) {
        const tile = Game.board[index];
        const col = index % 4, row = Math.floor(index / 4);
        const left = pad + col * (cell + gap), top = pad + row * (cell + gap);
        if (tile === 0) {
          Object.assign(els.emptySlot.style, { left: `${left}px`, top: `${top}px`, width: `${cell}px`, height: `${cell}px` });
        } else {
          const node = Game.tileNodes.get(tile);
          if (!node) continue;
          Object.assign(node.style, { left: `${left}px`, top: `${top}px`, width: `${cell}px`, height: `${cell}px` });
          node.setAttribute('aria-label', `Tile ${tile}, row ${row + 1}, column ${col + 1}`);
          node.classList.toggle('is-movable', Game.active && !Game.paused && !Game.shuffling && isAdjacent(index, Game.board.indexOf(0)));
        }
      }
    }
    function createTiles() {
      if (Game.tileNodes.size) return;
      for (let tile = 1; tile <= 15; tile++) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'tile'; button.textContent = String(tile);
        button.dataset.tile = String(tile); button.tabIndex = -1; button.setAttribute('role', 'gridcell');
        Game.tileNodes.set(tile, button); els.board.append(button);
      }
      els.emptySlot.setAttribute('role', 'gridcell');
    }
    function renderBoard() {
      createTiles();
      const locked = Game.shuffling || Game.paused || Game.finished || !Game.active;
      els.board.classList.toggle('is-locked', locked);
      els.board.classList.toggle('is-shuffling', Game.shuffling);
      for (let index = 0; index < Game.board.length; index++) {
        const tile = Game.board[index];
        if (tile === 0) continue;
        const node = Game.tileNodes.get(tile);
        node.style.setProperty('--tile-order', String((tile + index) % 7));
        node.disabled = locked;
      }
      els.newGame.disabled = Game.shuffling;
      els.restart.disabled = Game.shuffling || !Game.startBoard;
      els.pauseButton.disabled = Game.shuffling || Game.finished || !Game.active;
      els.pauseOverlay.hidden = !Game.paused;
      els.pauseButton.classList.toggle('pause-active', Game.paused);
      els.pauseButton.setAttribute('aria-pressed', String(Game.paused));
      els.pauseLabel.textContent = Game.paused ? 'Resume' : 'Pause';
      setMode(Game.shuffling ? 'MIXING' : Game.paused ? 'PAUSED' : Game.finished ? 'SOLVED' : Game.active ? 'IN PLAY' : 'READY', Game.paused ? 'is-paused' : Game.active && !Game.finished ? 'is-playing' : '');
      layoutBoard(); renderStats();
    }
    function applyTheme(theme) {
      document.body.dataset.theme = theme;
      els.theme.setAttribute('aria-pressed', String(theme === 'dark'));
      els.theme.setAttribute('aria-label', theme === 'dark' ? 'Yorug‘ rejimni yoqish' : 'Qorong‘i rejimni yoqish');
      els.theme.title = theme === 'dark' ? 'Dark mode' : 'Light mode';
      document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#171925' : '#f5f6fb';
    }
    function applySound(enabled) {
      document.body.classList.toggle('sound-muted', !enabled);
      els.sound.setAttribute('aria-pressed', String(enabled));
      els.sound.setAttribute('aria-label', enabled ? 'Ovozni o‘chirish' : 'Ovozni yoqish');
      els.sound.title = enabled ? 'Sound on' : 'Sound off';
      Sound.setEnabled(enabled);
    }
    function openDialog(dialog) {
      if (!dialog.open) dialog.showModal();
    }
    function closeDialog(dialog) { if (dialog.open) dialog.close(); }
    return { formatTime, scoreFor, currentElapsed, renderBoard, renderStats, layoutBoard, applyTheme, applySound, openDialog, closeDialog };
  })();

  function isAdjacent(first, second) {
    const rowA = Math.floor(first / 4), rowB = Math.floor(second / 4);
    return (rowA === rowB && Math.abs(first - second) === 1) || (Math.abs(rowA - rowB) === 1 && first % 4 === second % 4);
  }
  function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
  function stopTimer() { if (Game.timer !== null) { clearInterval(Game.timer); Game.timer = null; } }
  function startTimer() {
    stopTimer(); Game.active = true; Game.paused = false; Game.finished = false;
    Game.startedAt = Date.now(); Game.timer = setInterval(UI.renderStats, 250);
  }
  function randomNeighbor(blank, previous) {
    const options = [blank - 4, blank + 4];
    if (blank % 4 !== 0) options.push(blank - 1);
    if (blank % 4 !== 3) options.push(blank + 1);
    const valid = options.filter(index => index >= 0 && index < 16 && index !== previous);
    const source = valid.length ? valid : options.filter(index => index >= 0 && index < 16);
    return source[Math.floor(Math.random() * source.length)];
  }
  async function createNewGame() {
    if (Game.shuffling) return;
    stopTimer();
    Game.shuffling = true; Game.paused = false; Game.finished = false; Game.active = false;
    Game.elapsedMs = 0; Game.startedAt = 0; Game.moves = 0; Game.board = [...GOAL];
    UI.renderBoard();
    // A legal random walk from the solved board guarantees reachability for every shuffle.
    let previousBlank = -1;
    const steps = 54 + Math.floor(Math.random() * 19);
    for (let step = 0; step < steps; step++) {
      const blank = Game.board.indexOf(0);
      const chosen = randomNeighbor(blank, previousBlank);
      [Game.board[blank], Game.board[chosen]] = [Game.board[chosen], Game.board[blank]];
      previousBlank = blank;
      UI.renderBoard();
      await sleep(27);
    }
    // A rare short cycle can undo the final walk; keep the generated puzzle non-solved.
    if (Game.board.every((value, index) => value === GOAL[index])) {
      const blank = Game.board.indexOf(0), neighbor = randomNeighbor(blank, -1);
      [Game.board[blank], Game.board[neighbor]] = [Game.board[neighbor], Game.board[blank]];
    }
    Game.startBoard = [...Game.board];
    Game.shuffling = false; startTimer(); UI.renderBoard();
  }
  function restartGame() {
    if (Game.shuffling || !Game.startBoard) return;
    stopTimer();
    Game.board = [...Game.startBoard]; Game.moves = 0; Game.elapsedMs = 0; Game.startedAt = 0;
    Game.paused = false; Game.finished = false; Game.shuffling = false;
    UI.closeDialog(els.win); startTimer(); UI.renderBoard();
  }
  function pauseGame() {
    if (!Game.active || Game.finished || Game.shuffling) return;
    if (Game.paused) {
      Game.paused = false; Game.startedAt = Date.now();
      Game.timer = setInterval(UI.renderStats, 250);
    } else {
      Game.elapsedMs += Date.now() - Game.startedAt; Game.paused = true; stopTimer();
    }
    UI.renderBoard();
  }
  function finishGame() {
    const finalElapsed = UI.currentElapsed();
    stopTimer(); Game.active = false; Game.paused = false; Game.finished = true;
    Game.elapsedMs = finalElapsed;
    const score = UI.scoreFor(Game.moves, Game.elapsedMs);
    Storage.record(score, Game.elapsedMs);
    UI.renderBoard(); Sound.win();
    document.getElementById('win-time').textContent = UI.formatTime(Game.elapsedMs);
    document.getElementById('win-moves').textContent = String(Game.moves);
    document.getElementById('win-score').textContent = score.toLocaleString();
    celebrate();
    setTimeout(() => UI.openDialog(els.win), 220);
  }
  function celebrate() {
    const colors = ['#7768ea', '#eeae48', '#e985a0', '#48b99b', '#8c7dfa'];
    els.confetti.replaceChildren();
    for (let index = 0; index < 38; index++) {
      const piece = document.createElement('i');
      piece.style.setProperty('--x', `${Math.random() * 100}%`);
      piece.style.setProperty('--size', `${4 + Math.random() * 5}px`);
      piece.style.setProperty('--color', colors[index % colors.length]);
      piece.style.setProperty('--rotate', `${Math.random() * 120}deg`);
      piece.style.setProperty('--drift', `${Math.round(Math.random() * 100 - 50)}px`);
      piece.style.setProperty('--duration', `${1.8 + Math.random() * 1.5}s`);
      piece.style.setProperty('--delay', `${Math.random() * .45}s`);
      els.confetti.append(piece);
    }
  }
  function moveTile(index) {
    if (!Game.active || Game.paused || Game.shuffling || Game.finished) return false;
    const blank = Game.board.indexOf(0);
    if (index < 0 || index > 15 || !isAdjacent(index, blank)) return false;
    [Game.board[index], Game.board[blank]] = [Game.board[blank], Game.board[index]];
    Game.moves += 1; Sound.move(); UI.renderBoard();
    if (Game.board.every((value, position) => value === GOAL[position])) finishGame();
    return true;
  }
  function onBoardKeydown(event) {
    const offsets = { ArrowUp: -4, ArrowDown: 4, ArrowLeft: -1, ArrowRight: 1 };
    if (!(event.key in offsets)) return;
    event.preventDefault();
    const blank = Game.board.indexOf(0), delta = offsets[event.key], source = blank + delta;
    if (source < 0 || source > 15) return;
    if ((delta === -1 || delta === 1) && Math.floor(source / 4) !== Math.floor(blank / 4)) return;
    moveTile(source);
  }
  function onPointerDown(event) {
    const tileNode = event.target.closest('.tile');
    if (!tileNode || !els.board.contains(tileNode)) return;
    Game.pointer = { tile: Number(tileNode.dataset.tile), x: event.clientX, y: event.clientY, pointerId: event.pointerId };
  }
  function onPointerUp(event) {
    if (!Game.pointer) return;
    const gesture = Game.pointer; Game.pointer = null;
    const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
    if (Math.hypot(dx, dy) < 24) return;
    Game.suppressClickUntil = Date.now() + 450;
    const index = Game.board.indexOf(gesture.tile), blank = Game.board.indexOf(0);
    let direction = -1;
    if (Math.abs(dx) > Math.abs(dy)) direction = dx > 0 ? 1 : -1;
    else direction = dy > 0 ? 4 : -4;
    if (index + direction === blank && isAdjacent(index, blank)) moveTile(index);
  }

  els.board.addEventListener('click', event => {
    if (Date.now() < Game.suppressClickUntil) { event.preventDefault(); return; }
    const tileNode = event.target.closest('.tile');
    if (tileNode) moveTile(Game.board.indexOf(Number(tileNode.dataset.tile)));
  });
  els.board.addEventListener('keydown', onBoardKeydown);
  els.board.addEventListener('pointerdown', onPointerDown);
  els.board.addEventListener('pointerup', onPointerUp);
  els.board.addEventListener('pointercancel', () => { Game.pointer = null; });
  els.newGame.addEventListener('click', createNewGame);
  els.restart.addEventListener('click', restartGame);
  els.pauseButton.addEventListener('click', pauseGame);
  document.getElementById('overlay-resume').addEventListener('click', pauseGame);
  els.sound.addEventListener('click', () => { const next = !Storage.get().sound; Storage.setPreference('sound', next); UI.applySound(next); });
  els.theme.addEventListener('click', () => { const next = document.body.dataset.theme === 'dark' ? 'light' : 'dark'; Storage.setPreference('theme', next); UI.applyTheme(next); });
  document.getElementById('open-rules').addEventListener('click', () => UI.openDialog(els.rules));
  document.getElementById('win-new-game').addEventListener('click', () => { UI.closeDialog(els.win); createNewGame(); });
  document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => UI.closeDialog(document.getElementById(button.dataset.close))));
  [els.rules, els.win].forEach(dialog => {
    dialog.addEventListener('click', event => { if (event.target === dialog) UI.closeDialog(dialog); });
    dialog.addEventListener('close', () => { els.board.focus({ preventScroll: true }); });
  });
  Game.resizeObserver = new ResizeObserver(UI.layoutBoard);
  Game.resizeObserver.observe(els.board);

  UI.applyTheme(Storage.get().theme);
  UI.applySound(Storage.get().sound);
  UI.renderBoard();
  createNewGame();
})();
