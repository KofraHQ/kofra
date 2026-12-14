# Installing with pip

Python packages published to the store can be installed with `pip`, with no extra software. The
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
