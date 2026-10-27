import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { assets } from '../../game/assets.js';
import { CASTLING_SYMBOL } from '../../game/castlingMarker.js';
import { hideModal, showModal } from '../../game/modalFocus.js';

const PLATFORMS = [13, 15, 16, 17, 18, 19];
const MESSAGES = {
  ready: 'Click either piece marked ↔, then the other to castle.',
  selected: 'Now click the rook.',
  moving: 'Watch out for gravity!',
  falling: 'Watch out for gravity!',
  done: 'You did it! The king moves 2 squares toward the rook. The rook takes the square the king crossed.',
};

export default function CastlingGuideModal({ onClose }) {
  const modalRef = useRef(null);
  const kingRef = useRef(null);
  const timers = useRef([]);
  const busy = useRef(false);
  const [phase, setPhase] = useState('ready');
  const [selected, setSelected] = useState(null);
  const [positions, setPositions] = useState({ king: [1, 1], rook: [1, 4] });

  useLayoutEffect(() => {
    const modal = modalRef.current;
    showModal(modal);
    kingRef.current?.focus({ preventScroll: true });
    return () => {
      timers.current.forEach(clearTimeout);
      hideModal(modal);
    };
  }, []);

  const reset = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    busy.current = false;
    setSelected(null);
    setPositions({ king: [1, 1], rook: [1, 4] });
    setPhase('ready');
    kingRef.current?.focus({ preventScroll: true });
  };
  const select = piece => {
    if (busy.current || phase === 'done') return;
    if (!selected || selected === piece) {
      const next = selected === piece ? null : piece;
      setSelected(next);
      setPhase(next ? 'selected' : 'ready');
      return;
    }
    busy.current = true;
    setSelected(null);
    setPhase('moving');
    setPositions({ king: [1, 3], rook: [1, 2] });
    timers.current.push(setTimeout(() => {
      setPhase('falling');
      setPositions({ king: [1, 3], rook: [2, 2] });
      timers.current.push(setTimeout(() => {
        setPhase('done'); busy.current = false;
      }, 650));
    }, 1100));
  };
  const onKeyDown = event => {
    if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
    if (event.key === 'Tab') {
      const buttons = [...modalRef.current.querySelectorAll('button:not(:disabled)')];
      const first = buttons[0], last = buttons.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  };

  return createPortal(<div ref={modalRef} id="castlingGuideModal"
    className="leaderboard-modal beginner-screen castling-screen" role="dialog" aria-modal="true"
    aria-labelledby="castlingGuideTitle" aria-hidden="true" onKeyDown={onKeyDown}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="guide-content beginner-content castling-content">
      <button type="button" className="castling-close" aria-label="Close castling guide" onClick={onClose}>×</button>
      <h2 id="castlingGuideTitle" className="beginner-title">How to Castle</h2>
      <div className="castling-demo">
        <div className="beginner-board castling-board" role="group" aria-label="Interactive castling practice"
          data-phase={phase} aria-busy={phase === 'moving' || phase === 'falling'}>
          {Array.from({ length: 20 }, (_, index) => <div key={index} className="beginner-tile" aria-hidden="true">
            <img src={(Math.floor(index / 5) + index % 5) % 2 ? assets.tiles.light : assets.tiles.dark} alt="" />
            {PLATFORMS.includes(index) && <img src={assets.tiles.blockOpen} alt="" />}
          </div>)}
          {['king', 'rook'].map(piece => <button key={piece} ref={piece === 'king' ? kingRef : undefined}
            type="button" className={`castling-piece${selected === piece ? ' castling-piece--selected' : ''}`}
            data-piece={piece} data-row={positions[piece][0]} data-col={positions[piece][1]}
            style={{ '--piece-x': positions[piece][1], '--piece-y': positions[piece][0] }}
            aria-label={piece === 'king' ? 'Select king' : 'Select special rook'} aria-pressed={selected === piece}
            aria-disabled={phase === 'moving' || phase === 'falling' || phase === 'done'} onClick={() => select(piece)}>
            <img className="beginner-piece-image" src={`/assets/images/game/piece-${piece}.svg`} alt="" />
            {(phase === 'ready' || phase === 'selected') && <span className="castling-pair-mark" aria-hidden="true">{CASTLING_SYMBOL}</span>}
          </button>)}
        </div>
        <p className="beginner-piece-explanation" role="status">
          {phase === 'selected' && selected === 'rook' ? 'Now click the king.' : MESSAGES[phase]}
        </p>
      </div>
      <ul className="castling-rules">
        <li>Castling moves the king and rook together in one turn: the king moves 2 squares toward the rook, and the rook moves to the square the king crossed.</li>
        <li>Neither piece has moved before. Moving back doesn't count.</li>
        <li>Same row, 2+ squares apart, with a clear path between them.</li>
      </ul>
      <div className="beginner-actions castling-actions">
        <button type="button" className="start-screen-action start-screen-action--start castling-retry" onClick={reset}>
          <span className="start-screen-action-frame" aria-hidden="true"><img src="/assets/images/home/button-start.webp" alt="" /></span>
          <span className="start-screen-action-label">Try Again</span>
        </button>
        <button type="button" className="start-screen-action start-screen-action--guide" onClick={onClose}>
          <span className="start-screen-action-frame" aria-hidden="true"><img src="/assets/images/home/button-guide.webp" alt="" /></span>
          <span className="start-screen-action-label">Back to Game</span>
        </button>
      </div>
    </div>
  </div>, document.body);
}
