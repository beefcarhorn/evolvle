import type { DailyLeaderboardRow, Friend } from "../lib/types";

type Props = {
  meEmail: string | null;
  today: string;
  friendEmail: string;
  setFriendEmail: (next: string) => void;
  onAddFriend: () => void;
  friends: Friend[];
  leaderboard: DailyLeaderboardRow[];
};

export default function FriendsPage(props: Props) {
  return (
    <section className="panel slim-panel tab-panel">
      <h2>Friends</h2>
      {!props.meEmail ? (
        <p className="meta-line">Log in from Account to add friends and compare daily times.</p>
      ) : (
        <>
          <div className="row">
            <input placeholder="friend email" value={props.friendEmail} onChange={(e) => props.setFriendEmail(e.target.value)} />
            <button onClick={props.onAddFriend}>Add Friend</button>
          </div>
          <div className="chips">
            {props.friends.length ? props.friends.map((friend) => <span key={friend.id} className="chip">{friend.email}</span>) : <span className="meta-line">No friends yet.</span>}
          </div>
          <h3>Daily Times ({props.today})</h3>
          <div className="leaderboard">
            {props.leaderboard.length ? props.leaderboard.map((row, idx) => (
              <div key={`${row.userId}-${idx}`} className="leader-row">
                <span>{idx + 1}. {row.email}{row.isYou ? " (you)" : ""}</span>
                <span>{row.solveSeconds}s</span>
              </div>
            )) : <div className="meta-line">No solved times yet for your circle today.</div>}
          </div>
        </>
      )}
    </section>
  );
}
