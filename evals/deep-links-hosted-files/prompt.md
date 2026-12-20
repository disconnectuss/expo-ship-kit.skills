---
tags: [expo-deep-links]
max_turns: 25
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

product links like https://shop.example.com/p/123 still open in safari on the testflight build, and the play store build shows the "open with" chooser. app config looks right to me (associatedDomains + autoVerify are there). the .well-known files are in public/ and go out with the web export on vercel. play console's app signing page says the SHA-256 is 52:6F:C6:4E:22:58:33:5D:19:AF:E7:BA:5B:33:EE:93:46:4C:3C:EB:24:C5:F3:05:E5:91:59:D1:2F:10:D4:53. what's wrong?
