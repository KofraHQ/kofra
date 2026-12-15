# Installing with pip, apt and dnf

The store can act as a package repository, so people can install and update with the tools they already
use. All three follow the store's normal rules: a private app only shows up for people who may use it, and
every install is counted against the person like any other download. Use an [API token](/publish/tokens)
as the password. Anyone can make a read-only one under **Account → API tokens**.

## pip

Python packages published to the store can be installed with `pip`. The
store acts as a package index. Apps with the **Python** type and at least one `.whl` or `.tar.gz` file
are listed in it. Who can see what follows the store's normal rules, so a private app only shows up for
people who may use it, and every install is counted against the person like any other download.

## Install a package

```bash
pip install --index-url https://__token__:kfr_YOUR_TOKEN@apps.example.com/pypi/simple/ some-package
```

- The user name can be anything. The **password is an [API token](/publish/tokens)**.
- Anyone can make a token for this: **Account → API tokens**. Members get a read-only token, which is
  all `pip` needs.
- If the store lets people browse without signing in, you can leave the credentials out.
- To make it permanent, put the address in `pip.conf` (`index-url`) or use `--extra-index-url` to
  keep PyPI as well. Use a [keyring or a netrc file](https://pip.pypa.io/en/stable/topics/authentication/)
  so the token isn't in shell history.

## Publish one

Create an app of type **Python** whose address name (slug) matches the package name, for example
`bench-lib` for `bench_lib`. `pip` treats `-`, `_` and `.` as the same character, so they all match.
Then upload the `.whl` (and optionally the `.tar.gz`) as a release, with the version equal to the
package's. Keep the file names exactly as `python -m build` made them, because `pip` checks them.

Yanked releases and withdrawn files aren't listed. Not covered yet: uploading with `twine`, and
reading metadata such as `Requires-Python` from the wheel, so `pip` picks a version without knowing whether it
fits your Python until it opens the file.

## apt (Debian, Ubuntu)

Upload `.deb` files as releases. The store reads each package's name, version, architecture and
dependencies from the file itself and lists it in a repository at `/apt/`.

```bash
# /etc/apt/sources.list.d/kofra.list
deb [trusted=yes] https://apps.example.com/apt ./

# /etc/apt/auth.conf.d/kofra.conf   (chmod 600; leave it out if the store needs no sign-in)
machine apps.example.com login __token__ password kfr_YOUR_TOKEN
```

```bash
sudo apt update && sudo apt install bench-tool
```

`[trusted=yes]` is there because the repository isn't signed, so apt can't check a signature. Always
use HTTPS, which protects the files in transit, and the checksums in the index still catch a damaged
download. Signing the repository is not built yet.

## dnf and yum (Fedora, RHEL, Rocky, openSUSE)

Upload `.rpm` files. They're listed in a repository at `/rpm/`.

```ini
# /etc/yum.repos.d/kofra.repo
[kofra]
name=Kofra
baseurl=https://apps.example.com/rpm/
enabled=1
gpgcheck=0
repo_gpgcheck=0
username=__token__
password=kfr_YOUR_TOKEN
```

```bash
sudo dnf install bench-tool
```

`gpgcheck=0` skips the package signature check. If your packages are signed with your own key, import
that key and set `gpgcheck=1`; the repository itself isn't signed.

## What to know

- The index is built for the person asking, so two people can see different lists.
- Each package file is read once, then remembered. A file the store can't read (not a real package, or
  compressed with a method it doesn't support) is left out of the index and a line is written to the log.
- `.deb` packages compressed with `gzip` or `xz` work everywhere. `zstd` needs the server to run Node.js
  22.15 or later, which the bundled Node.js in the current packages is not.
- Dependencies on other packages are listed so apt and dnf can pull them from your normal repositories
  or from this one. The store doesn't resolve them itself.
- Not covered yet: repository signing, source packages, and `zypper` or `apk` specifics.
