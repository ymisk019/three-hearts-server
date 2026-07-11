# Deploying the online server to Fly.io

This folder is a complete, ready-to-deploy Node.js server. You don't need
to write any code — just deploy it.

## 1. Install flyctl and log in

- Install: https://fly.io/docs/flyctl/install/
- Then run:
  ```
  fly auth login
  ```
  (opens a browser to sign in / create a free Fly.io account)

## 2. Launch the app

From inside this `server/` folder, run:

```
fly launch
```

It will ask a few questions:
- **App name**: pick something unique, e.g. `three-hearts-online` (this
  becomes part of your URL: `https://three-hearts-online.fly.dev`)
- **Region**: pick whichever is closest to you
- **Postgres / Redis database?** → No, this server doesn't need one
- **Deploy now?** → Yes (or run `fly deploy` afterward if it says no)

This detects the `Dockerfile` automatically and generates a `fly.toml`
for you.

## 3. Get your server URL

```
fly status
```

Your server is live at `https://<your-app-name>.fly.dev`. Test it:

```
curl https://<your-app-name>.fly.dev/health
```

You should get back `{"ok":true}`.

## 4. Point the game at it

Open `Scriptes/online.gd` in the Godot project and set:

```gdscript
const SERVER_URL := "https://<your-app-name>.fly.dev"
```

That's it — Online 1v1 and the Leaderboard menus will now work.

## Notes

- **Free tier**: Fly.io's free allowance is enough for a hobby project
  like this (the server is tiny and idles when nobody's playing).
- **Data persistence**: player tokens are saved to `players.json` on the
  machine's disk. Without a Fly Volume, that file resets whenever the
  machine restarts or you redeploy. To make it permanent:
  ```
  fly volumes create data --size 1
  ```
  then add this to `fly.toml`:
  ```toml
  [mounts]
    source = "data"
    destination = "/data"
  ```
  and redeploy with `fly deploy`. The server already reads the
  `DATA_DIR` env var — set it to `/data` in `fly.toml`'s `[env]` section:
  ```toml
  [env]
    DATA_DIR = "/data"
  ```
- **Updating the server later**: edit `server.js`, then just run
  `fly deploy` again from this folder.
- **Logs**: `fly logs` streams what the server is doing — handy for
  debugging matchmaking issues.
