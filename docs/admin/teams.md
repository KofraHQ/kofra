# Teams and private apps

By default every app is visible to everyone who can sign in. **Teams** let you limit an app to certain people, such as a hardware group or one department.

## Create a team

Open **Admin → Teams**, type a name and choose **Create team**. Open the team to add people by their email address. People appear in the list after they first sign in, or once an admin adds them under **People**. Removing someone takes effect straight away.

## Limit an app to teams

On the app's **Manage** page, under **Who can see it**, choose **Only chosen teams** and tick the teams. Save.

- The app disappears from the store, search, Discover and announcements for everyone else. Its page, files, icon, screenshots, reviews and likes all answer "not found" to them.
- The app's owner and admins can always see it, even if they aren't in a chosen team.
- Publishers can only choose teams they belong to. Admins can choose any team.
- Choose **Everyone who can sign in** to open it up again. The team links are cleared.

The Manage page and the app's own page show a lock note listing the teams, to its owner and admins only.

## Let people ask for access

Choose **Listed, but people ask to use it** instead. Everyone who can sign in sees the app's name, summary, icon and publisher, but nothing else: no files, versions, screenshots, reviews or numbers. They get a **Request access** button and can add a note about why.

- The owner and admins see the request under **Access requests** in the sidebar (with a count), and on the app's Manage page. **Approve** lets that person see, download and install the app. **Send back** needs a reason, which the person sees.
- Chosen teams, if you tick any, get in without asking.
- With email set up, the owner and admins are emailed when someone asks, and the person is emailed the decision.
- A person can withdraw a waiting request, and ask again after one is sent back.
- On the Manage page, the owner or an admin can remove anyone who was let in. They are locked out again straight away.
- Publishers decide on their own apps only. Admins decide on any.

An app set to **Only chosen teams** stays fully hidden and takes no requests.

## What stays the same

- Anyone who can see an app can download it, and the download is counted per person as usual.
- An announcement about a limited app, and its email, only reach people who can see the app.
- Telemetry from an app is unaffected. It's sent by the app itself with its ingest key.
- Deleting a team doesn't delete the apps. An app that was limited only to it becomes visible to its owner and admins only. Open the app's Manage page to choose new teams or open it up.

Teams are managed in Kofra. Mapping teams from directory or single sign-on groups isn't built yet.
