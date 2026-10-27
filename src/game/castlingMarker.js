export const CASTLING_SYMBOL = '↔';

// Retained castling rights, even when the path is temporarily blocked.
// Legacy replay frames without movement history cannot establish these rights.
export function hasCastlingRight(player, players) {
  if (player?.hasMoved !== false) return false;
  const partnerType = player.pieceType === 'king' ? 'castle_rook'
    : player.pieceType === 'castle_rook' ? 'king' : null;
  return partnerType !== null && players.some(other => other.pieceType === partnerType && other.hasMoved === false);
}
