# Changelog

## 2.0.0

- The Hush sidebar is now one visual view with Workspace, Drive and Activity tabs, replacing the three tree views.
- Setup and unlocking happen right in the sidebar instead of an editor tab.
- Click a file to see its keys (values stay hidden), how it compares with Drive, and its version history with restore.
- Linking a Drive project to a folder checks the folder structure first and shows what will be pulled, kept or skipped. Linked nested `.env` files are pulled to their own folders, and the project can be renamed in Drive to match the folder.
- Renamed or moved folders keep their backups: projects remember earlier names and remotes, and links now survive opening the folder from another workspace.
- Hush suggests the right Drive project when a folder with no backups matches one.
- Loading and refresh progress show in the sidebar, along with an offline notice.
- Projects with the same name in Drive are marked.
- Fixed: setup said no .env files were found while the workspace was still being scanned.
- Fixed: the Done button in setup stopped backing up your files instead of closing setup.

## 1.0.5

- The .env editor opens in the Raw view by default.

## 1.0.4

- Selected text stays readable in the Raw view.
- Undo and redo in the Raw view keep the text in sync with the file.

## 1.0.3

- Link a renamed or moved folder to its old backups, then pull everything from This Workspace.
- Delete a whole project's backups from Other Projects in Drive.
- Unlink a folder from linked backups.

## 1.0.2

- Delete backups you no longer need, one at a time or several at once.
- Icons for the Hush sidebar views.

## 1.0.1

- Smaller font in the Raw view.
- Long lines now wrap in the Raw view.

## 1.0.0
- Change color and fixed font size issues

## 0.1.0

- First release.
- Encrypted backup of `.env` files to your own Google Drive.
- Automatic upload on save, manual pull, push all and pull all.
- Conflict detection with a side-by-side compare.
- Version history with restore.
- Change passphrase, rotate vault key, lock, disconnect and delete vault.
