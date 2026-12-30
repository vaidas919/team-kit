# What is not included, and why

Not legal advice; read the current terms of each supplier yourself.

- **Claude Code and Codex** are not in this repository. The image recipe installs them from their makers' npm packages, and your use of them falls under Anthropic's and OpenAI's terms.
- **No login and no key.** Everybody uses their own. For Claude that is an API key; the setup has no way to use a Claude subscription login. For Codex it is Codex's own sign-in with your own ChatGPT account, one run at a time, on your own computer. OpenAI recommends an API key for automation and describes the login as an option for trusted, private use.
- **Models** are downloaded by Ollama from their publishers, under their own licences. No model file is here.
- **No training on the answers of Claude or Codex.** The local model is used as it comes: it searches, sorts and answers small questions. The members' own models are that same public model plus one page of plain text. Nothing here trains a model on what they write.
- **Forgejo, llama.cpp, Python, Node, Debian packages** come from their own publishers, under their own licences, pinned where a version matters.
- Independent project, not made or endorsed by any of them.
