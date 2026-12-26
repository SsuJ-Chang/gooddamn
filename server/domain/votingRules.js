const { isRoomMember, isRoomOwner, VOTING_VALUES } = require('./roomRules');

const failure = (code, message) => ({ success: false, code, message });
const success = changed => ({ success: true, changed });

function castVote(room, memberId, { roundId, vote }) {
  if (!isRoomMember(room, memberId)) return failure('FORBIDDEN', 'Not a room member.');
  if (vote !== null && !VOTING_VALUES.includes(vote)) return failure('INVALID_REQUEST', 'Invalid vote.');
  if (room.roundId !== roundId || room.votesVisible) {
    return failure('ROUND_CLOSED', 'This voting round is closed or has changed.');
  }
  room.users.get(memberId).vote = vote;
  return success(true);
}

function validateOwnerRound(room, memberId, roundId) {
  if (!isRoomOwner(room, memberId)) return failure('FORBIDDEN', 'Room owner required.');
  if (room.roundId !== roundId) return failure('ROUND_CLOSED', 'Voting round has changed.');
  return null;
}

function revealVotes(room, memberId, { roundId }) {
  const error = validateOwnerRound(room, memberId, roundId);
  if (error) return error;
  if (room.votesVisible) return success(false);
  room.votesVisible = true;
  return success(true);
}

function resetVotes(room, memberId, { roundId }) {
  const error = validateOwnerRound(room, memberId, roundId);
  if (error) return error;
  room.votesVisible = false;
  room.roundId++;
  for (const user of room.users.values()) user.vote = null;
  return success(true);
}

module.exports = { castVote, revealVotes, resetVotes };
