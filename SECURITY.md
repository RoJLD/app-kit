# Security

**Tell us in private first**: on this repository's page, « Security », then « Report a vulnerability ». Please do not open an
issue for it. Say what an attacker could do, and how to see it happen.

One person maintains this kit in their spare time. There is no promised delay and no reward. The latest version is the only
one that gets fixes. An app takes them with `node create.mjs --update <app folder>`: nothing updates by itself.

What the kit is meant to hold against, and where a report helps most:

- a page of another site that sends a request to an app on this computer;
- a visitor of an opened app who reads or changes what is not theirs, or gets in without an invitation;
- a private key or a password that reaches the page, a log, or git.

Out of its reach: someone who already uses the computer under the owner's account, and an app put behind a proxy without its
sign-in.
