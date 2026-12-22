# Fitbox

Picks an outfit from your own clothes. A one-page web app: https://fitboxapp.github.io

- `index.html`: the whole app. `sw.js`: offline support.
- `cut/`: background cut-out that runs on the device.
- `worker/`: the Cloudflare Worker behind the Tidy up button. Only the owner's account can use it.
- `firestore.rules.txt`: the database access rules.

Licence: AGPL-3.0, because the cut-out model uses it.
