# X Writer

1. Open chrome://extensions in Chrome.
2. Enable Developer mode. Select Load unpacked.
3. Select the x-writer folder. Reload any open X tabs.
4. Sign in to X. Open https://x.com/home in a desktop window.

Use the English X interface. The extension uses the X home page editor with a textarea.
If X gives your account a different editor, the editor may not appear.

- Select **B** / **I** in the editor (or press `⌘B` / `⌘I` on macOS, `Ctrl+B` / `Ctrl+I` on Windows/Linux) to apply native X Bold and Italic formatting. Formatting is shown live in the editor (including inside `/compose/post` dialogs), saved with local drafts, and sent using X's native `richtext_options` (requires X Premium for X to render native formatting on posts).
- To start a thread, enter the first post and select +. Add each subsequent post in the X dialog. Select Post all only when the thread is ready.
- Select the calendar icon to set the date and time. Check the time zone. Complete the schedule in X. Your upcoming scheduled posts appear in **Scheduled posts** in the sidebar with their scheduled time; select any entry to edit its text, Bold/Italic formatting, or scheduled time directly in the composer (or delete it).
- Save draft stores only the text in Chrome on this device. Select a saved draft to edit it. Select × to delete it. Posting does not delete the saved copy. Check media, polls and schedule settings before you post.
- Select My profile to update My posts. Writer stores up to 40 recent post excerpts and links from the profile in Chrome. The search button filters scheduled posts, saved drafts, and your posts.
- Select Writer above New post to change the background. The background also rotates on each reload and every 10 minutes while the home tab is visible.
- Select the speech bubble for direct messages. Select the arrow marked Writer to return.

Writer blocks the home timeline feed requests at the network layer and redirects Explore, search, trends, and notifications directly to the editor. Direct links to posts and profiles still work.

To restore the usual interface, disable X Writer at chrome://extensions and reload your X tabs. There is no time limit. Removing the extension deletes its local drafts.

## Post queue

1. Open **Post queue** in the sidebar. Add one or more daily times in the displayed time zone.
2. Write a single post. Select **Queue** in the editor. Writer chooses the next unused daily time at least two minutes from now and applies a random ±2 minute offset so posts do not publish at the exact same minute.
3. Check the date and time in the editor. Select **Schedule** to submit the post to X. Check **View Scheduled Posts** in the calendar to verify the result.

Writer stores your daily times and pending reservations for each X account in this Chrome profile. The times follow the computer's time zone. Queue skips both your scheduled posts on X and any pending reservations, and frees a slot automatically when you delete or reschedule a post.

If a queued post is still pending confirmation (or X rejects it), you can also select × by the dated reservation in Post queue to release it immediately. Removing a daily time or releasing a reservation does not cancel a scheduled post on X.

## License

X Writer is licensed under the [Apache License, Version 2.0](LICENSE).
