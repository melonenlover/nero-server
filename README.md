# NERO server

Knows who is playing with the NERO Client right now, so the game can show the NERO emblem next to their names.

- Players prove who they are through Mojang's session server, the way Minecraft servers check it. This server never receives a Microsoft or Minecraft token.
- Only "this player used NERO in the last minutes" is kept, in memory. No database, no log of players, no server addresses.
- `wears` is an accent colour and the names of up to six NERO cosmetics, like `8f7aff:cape-night,hat-santa`. Pictures are never accepted.
- An emote is only a name from the list every NERO brings along. The last one of each player is kept for a minute.
- Emotes that players made come with their movement: numbers for six joints, checked one by one. No name, no text, no picture.
- No dependencies. Node.js 22.18 or newer runs the TypeScript files directly.

```
npm start    # PORT, default 8787
npm test
```

| Request | Answer |
| --- | --- |
| `POST /v1/challenge` | A challenge, good for one minute |
| `POST /v1/session` `{ name, challenge }` | A session for 12 hours, after Mojang confirmed the player |
| `POST /v1/presence` `{ visible, players, wears }` | Which of these players use NERO, what they wear, and when to report again |
| `POST /v1/emote` `{ emote, film }` | Starts an emote, or ends it with `null`. `film` only for one the player made |
| `POST /v1/emotes` `{ players, after, own, wait }` | Waits `wait` seconds, at most 25, until one of these players starts or ends an emote. With `own`, the movements come along |
| `DELETE /v1/presence` | Leaves the list |
| `GET /health` | For Render |

Before asking for a session, the game joins at Mojang with `sha1("nero-presence:" + challenge)`.
Hashing in the game means that nobody, this server included, can use a challenge to get into a Minecraft server as that player.

NERO is not an official Minecraft product and is not approved by or associated with Mojang or Microsoft.

Online at https://nero-server.onrender.com (Render, free plan). It is deployed from the repository `nero-server`, which holds a copy of this folder.
