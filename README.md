<h1 align="center">OpenMates</h1>

<p align="center">Ask or call it, and see the answer.<br>Private by design, open source, on your server if you like.</p>

<p align="center"><b><a href="https://app.openmates.org">Open the app</a></b> &nbsp;·&nbsp; <b><a href="./docs/how/README.md">How it works</a></b> &nbsp;·&nbsp; <b><a href="./docs/own/README.md">Run your own</a></b> &nbsp;·&nbsp; <b><a href="https://signal.group/#CjQKIOlYZ63Rz7sibDjQ680wO1a0NcKxtfL0in2BA6Yvbr82EhDNd6GJYtaPfHn4BFcsETQq">Signal group</a></b></p>

<p align="center"><a href="#what-it-does">What it does</a> · <a href="#privacy">Privacy</a> · <a href="#your-own-server">Your own server</a> · <a href="#for-developers">For developers</a> · <a href="#architecture">Architecture</a> · <a href="#documentation">Documentation</a> · <a href="#take-part">Take part</a></p>

<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="./docs/images/readme/timeline-still.webp"><img width="320" alt="A phone with the timeline: somebody asks by voice whether to go by bike tomorrow, the answer appears as a card that says yes, and older chats stand above it" src="./docs/images/readme/timeline.webp"></picture></p>

<p align="center"><sub>The new timeline, coming soon. Waiting times are shortened.</sub></p>

## What it does

OpenMates is an assistant for everyday tasks, learning and work. It searches, plans, writes, builds and explains. Everything you asked for stands on one timeline.

### Answers you can see

Each answer gets the picture that fits it.

<!-- picture: answers | Four answers as cards: going by bike, a recipe, videos and a planet -->
<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/answers-dark.webp"><img width="900" alt="Four answers as cards: going by bike, a recipe, videos and a planet" src="./docs/images/readme/answers-light.webp"></picture></p>
<!-- /picture -->

### Tap one to see more

The same picture unfolds, with all the details.

<!-- picture: open | Three opened answers: going by bike, a recipe and the Moon -->
<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/open-dark.webp"><img width="900" alt="Three opened answers: going by bike, a recipe and the Moon" src="./docs/images/readme/open-light.webp"></picture></p>
<!-- /picture -->

### And there is more

Tap a picture to read about it.

<!-- pictures: use calling projects workflows memories files apps share devices -->
<p align="center">
<a href="./docs/use/calling.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/use-calling-dark.webp"><img width="164" alt="Calling" src="./docs/images/pages/use-calling-light.webp"></picture></a>
<a href="./docs/use/projects.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/use-projects-dark.webp"><img width="164" alt="Projects" src="./docs/images/pages/use-projects-light.webp"></picture></a>
<a href="./docs/use/workflows.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/use-workflows-dark.webp"><img width="164" alt="Workflows" src="./docs/images/pages/use-workflows-light.webp"></picture></a>
<a href="./docs/use/memories.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/use-memories-dark.webp"><img width="164" alt="Memories" src="./docs/images/pages/use-memories-light.webp"></picture></a>
<a href="./docs/use/files.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/use-files-dark.webp"><img width="164" alt="Files" src="./docs/images/pages/use-files-light.webp"></picture></a>
<a href="https://app.openmates.org/docs/apps"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/use-apps-dark.webp"><img width="164" alt="Apps and prices" src="./docs/images/pages/use-apps-light.webp"></picture></a>
<a href="./docs/use/share.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/use-share-dark.webp"><img width="164" alt="Share" src="./docs/images/pages/use-share-light.webp"></picture></a>
<a href="./docs/use/devices.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/use-devices-dark.webp"><img width="164" alt="Devices" src="./docs/images/pages/use-devices-light.webp"></picture></a>
</p>

<p align="center"><a href="./docs/use/README.md">All 16 pages about using OpenMates</a></p>
<!-- /pictures -->

## Privacy

Your device looks for private details and replaces them before a message is sent. It does not find all of them. Chats are encrypted on your device before they are stored.

<!-- picture: privacy | On your device the email address is found, a placeholder is sent, the address is put back, and the stored chat is unreadable -->
<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/privacy-dark.webp"><img width="900" alt="On your device the email address is found, a placeholder is sent, the address is put back, and the stored chat is unreadable" src="./docs/images/readme/privacy-light.webp"></picture></p>
<!-- /picture -->

The server reads a message in memory to answer it, and keeps the last 3 chats for up to 72 hours in a form it can open. So this is **not** end-to-end encryption.

<!-- pictures: how message privatedetails encryption servers -->
<p align="center">
<a href="./docs/how/message.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/how-message-dark.webp"><img width="164" alt="Your message" src="./docs/images/pages/how-message-light.webp"></picture></a>
<a href="./docs/how/privatedetails.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/how-privatedetails-dark.webp"><img width="164" alt="Private details" src="./docs/images/pages/how-privatedetails-light.webp"></picture></a>
<a href="./docs/how/encryption.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/how-encryption-dark.webp"><img width="164" alt="Encryption" src="./docs/images/pages/how-encryption-light.webp"></picture></a>
<a href="./docs/how/servers.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/how-servers-dark.webp"><img width="164" alt="Servers and data" src="./docs/images/pages/how-servers-light.webp"></picture></a>
</p>

<p align="center"><a href="./docs/how/README.md">All 9 pages about how it works</a></p>
<!-- /pictures -->

## Your own server

Two commands on a Mac or a Linux machine. It needs Docker, 8 GB of memory and 30 GB of disk.

```sh
curl -fsSL https://openmates.org/install.sh | sh
openmates server install
```

The second one asks for your AI provider key or your local model, downloads everything and starts it. Then open `http://localhost:5173`.

<!-- pictures: own install aikeys localai update online harden adddata fix -->
<p align="center">
<a href="./docs/own/install.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/own-install-dark.webp"><img width="164" alt="Install" src="./docs/images/pages/own-install-light.webp"></picture></a>
<a href="./docs/own/aikeys.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/own-aikeys-dark.webp"><img width="164" alt="Connect an AI" src="./docs/images/pages/own-aikeys-light.webp"></picture></a>
<a href="./docs/own/localai.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/own-localai-dark.webp"><img width="164" alt="Local models" src="./docs/images/pages/own-localai-light.webp"></picture></a>
<a href="./docs/own/update.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/own-update-dark.webp"><img width="164" alt="Update" src="./docs/images/pages/own-update-light.webp"></picture></a>
<a href="./docs/own/online.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/own-online-dark.webp"><img width="164" alt="Reachable" src="./docs/images/pages/own-online-light.webp"></picture></a>
<a href="./docs/own/harden.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/own-harden-dark.webp"><img width="164" alt="Secure it" src="./docs/images/pages/own-harden-light.webp"></picture></a>
<a href="./docs/own/adddata.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/own-adddata-dark.webp"><img width="164" alt="Own sources" src="./docs/images/pages/own-adddata-light.webp"></picture></a>
<a href="./docs/own/fix.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/own-fix-dark.webp"><img width="164" alt="Fix problems" src="./docs/images/pages/own-fix-light.webp"></picture></a>
</p>
<!-- /pictures -->

## For developers

Use the skills of OpenMates in your own app: search, maps, weather, images and more. <!-- number: free -->14<!-- /number --> of them work without an account.

```sh
npm install openmates
```

```js
import { OpenMates } from "openmates";

const om = new OpenMates({ apiKey });
const result = await om.apps.web.search({
  requests: [{ query: "solar energy" }],
});
```

<!-- pictures: dev first js python rest terminal skills webhooks keys -->
<p align="center">
<a href="./docs/dev/first.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/dev-first-dark.webp"><img width="164" alt="First request" src="./docs/images/pages/dev-first-light.webp"></picture></a>
<a href="./docs/dev/js.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/dev-js-dark.webp"><img width="164" alt="JavaScript" src="./docs/images/pages/dev-js-light.webp"></picture></a>
<a href="./docs/dev/python.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/dev-python-dark.webp"><img width="164" alt="Python" src="./docs/images/pages/dev-python-light.webp"></picture></a>
<a href="./docs/dev/rest.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/dev-rest-dark.webp"><img width="164" alt="REST" src="./docs/images/pages/dev-rest-light.webp"></picture></a>
<a href="./docs/dev/terminal.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/dev-terminal-dark.webp"><img width="164" alt="Terminal" src="./docs/images/pages/dev-terminal-light.webp"></picture></a>
<a href="https://app.openmates.org/docs/apps"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/dev-skills-dark.webp"><img width="164" alt="All skills" src="./docs/images/pages/dev-skills-light.webp"></picture></a>
<a href="./docs/dev/webhooks.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/dev-webhooks-dark.webp"><img width="164" alt="Webhooks" src="./docs/images/pages/dev-webhooks-light.webp"></picture></a>
<a href="./docs/dev/keys.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/dev-keys-dark.webp"><img width="164" alt="Keys and limits" src="./docs/images/pages/dev-keys-light.webp"></picture></a>
</p>

<p align="center"><a href="./docs/dev/README.md">All 9 pages for developers</a></p>
<!-- /pictures -->

## Architecture

<!-- picture: architecture | Web, Apple, terminal and SDKs share one Rust core and talk to the OpenMates server, which uses skills, AI models, Postgres and Vault -->
<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/readme/architecture-dark.webp"><img width="900" alt="Web, Apple, terminal and SDKs share one Rust core and talk to the OpenMates server, which uses skills, AI models, Postgres and Vault" src="./docs/images/readme/architecture-light.webp"></picture></p>
<!-- /picture -->

| Folder | What is inside |
| --- | --- |
| [`frontend/`](./frontend) | Web app and shared interface, Svelte |
| [`packages/`](./packages) | Rust core, terminal, SDKs |
| [`backend/core/`](./backend/core) | API, workers, data |
| [`backend/apps/`](./backend/apps) | Apps and their skills |
| [`apple/`](./apple) | iPhone, iPad, Mac, Watch |

<!-- pictures: how call pictures models sync -->
<p align="center">
<a href="./docs/how/call.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/how-call-dark.webp"><img width="164" alt="Calls" src="./docs/images/pages/how-call-light.webp"></picture></a>
<a href="./docs/how/pictures.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/how-pictures-dark.webp"><img width="164" alt="Answer pictures" src="./docs/images/pages/how-pictures-light.webp"></picture></a>
<a href="./docs/how/models.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/how-models-dark.webp"><img width="164" alt="AI models" src="./docs/images/pages/how-models-light.webp"></picture></a>
<a href="./docs/how/sync.md"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/pages/how-sync-dark.webp"><img width="164" alt="Sync" src="./docs/images/pages/how-sync-light.webp"></picture></a>
</p>

<p align="center"><a href="./docs/how/README.md">All 9 pages about how it works</a></p>
<!-- /pictures -->

## Documentation

Everything is written once, here in the repository, and shown at [app.openmates.org/docs](https://app.openmates.org/docs) too. Each page links to the code it describes and says when it was last checked.

| Start here | For whom |
| --- | --- |
| [Use OpenMates](./docs/use/README.md) | Everybody. What you can do, with pictures |
| [How it works](./docs/how/README.md) | The curious. What happens to a message, and who can read what |
| [Your own server](./docs/own/README.md) | Hosts. Install, update, back up, secure |
| [For developers](./docs/dev/README.md) | Programmers. JavaScript, Python, REST, terminal |
| [Specifications](./specifications) | Contributors. What each part must do, and its tests |

## Where we are

- ✅ **Live:** chats, apps, calls, terminal, own server
- 🔨 **Being built:** the timeline and the answer pictures shown above
- 🧪 **In testing:** iPhone, iPad, Mac and Apple Watch

## Take part

One person builds OpenMates so far. The most useful help is to try it and say what breaks or confuses you.

- [Signal group](https://signal.group/#CjQKIOlYZ63Rz7sibDjQ680wO1a0NcKxtfL0in2BA6Yvbr82EhDNd6GJYtaPfHn4BFcsETQq) for questions and ideas
- [GitHub issues](https://github.com/glowingkitty/OpenMates/issues) for bugs
- [CONTRIBUTING.md](./CONTRIBUTING.md) for your first change

Open source under the [AGPL 3.0](./LICENSE)
