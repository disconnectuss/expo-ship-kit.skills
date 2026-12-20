---
type: llm
focus: trace
weight: 1
---

The answer identifies that vercel.json redirects shop.example.com to www.shop.example.com, and that iOS and Android do not follow redirects when fetching the association files, so the files must be served on shop.example.com itself (exclude /.well-known from the redirect) or the www host must be the one declared in the app.
