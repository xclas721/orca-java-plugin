# Security policy

Brewhale runs a worker with your user account's access to the machine, starts a Java language server, downloads components and answers queries from local coding agents, so security reports matter to us.

## Reporting a vulnerability

Please report it privately through GitHub: on this repository, open **Security → Report a vulnerability**. Do not open a public issue for it.

Include what an attacker needs (for example a repository the victim opens, a web page, or another local user), the steps, and the version of the plugin and of Orca. You will get an answer within a week; a fix is released as a new version, and Orca offers it through `orca plugin update`.

## Scope

A workspace you trust is imported by Maven or Gradle, which runs its build scripts, as building it would; what a trusted build can do is expected. Anything a workspace you have not trusted can make happen (it runs in lightweight mode) is in scope, as is anything a web page or another local user can do.

## Supported versions

Only the newest release gets fixes.
