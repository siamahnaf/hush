# Changelog

## 2.0.1

- The Hush icon in the activity bar no longer shows a spinning badge during background checks. Loading shows only inside the Hush views.

## 2.0.0

- Setup and unlocking happen in the Hush sidebar instead of an editor tab.
- Expand any backed-up file in This Workspace to see its version history. Compare or restore any version from there.
- Linking a Drive project to a folder now opens a confirm screen that checks the folder structure first. It shows which files will be pulled, which are identical and which differ, lets you keep yours or use the cloud copy, and can create missing folders. Nested `.env` files are pulled to their own folders, and the project can be renamed in Drive to match the folder.
- Renamed or moved folders keep their backups: projects remember earlier names and remotes, and links now survive opening the folder from another workspace. Links to deleted projects are cleaned up.
- When a folder with no backups matches a project in your Drive, Hush suggests linking them.
- Rename a project in Google Drive from This Workspace or Other Projects in Drive.
- Projects in Drive with the same name show their git remote or "folder" so you can tell them apart.
- Loading and refresh progress show on the Hush views, along with an offline notice. The refresh button turns into a spinner the moment you click it.
- Files and Drive projects expand at once and show a loading row while their versions or file list come from Google Drive.
- Delete buttons on files with a backup in Drive and on projects in Other Projects in Drive.
- Every row in the Hush views has a tooltip.
- Fixed: setup said no .env files were found while the workspace was still being scanned, or when every file was only in Drive.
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
