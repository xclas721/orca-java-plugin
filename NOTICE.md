# Notices

This plugin's own code is under the Functional Source License, Version 1.1, MIT Future License
(FSL-1.1-MIT, see `LICENSE`): free to use, modify and share for any purpose except a Competing Use
(offering it, or something substantially similar, in a commercial product or service). Each version
becomes available under the MIT license two years after it is released. For a commercial license,
contact the author through GitHub (xclas721).
Software bundled into `dist/` (Monaco Editor and what it includes) is listed with its licenses in
`dist/THIRD_PARTY_NOTICES.txt`, which `npm run build` generates.

## Downloaded at run time

When no path is set in the plugin settings, the plugin downloads these exact builds on first use,
checks each against the SHA-256 pinned in `src/worker/components.ts`, and stores them in its cache
folder (`%LOCALAPPDATA%\orca-java\runtime` on Windows, `~/Library/Caches/orca-java/runtime` on
macOS, `~/.cache/orca-java/runtime` on Linux). They are not part of this plugin's source or
packages, and they keep their own licenses:

| Component | Version | License | Source |
| --- | --- | --- | --- |
| Eclipse JDT Language Server | 1.63.0 | [Eclipse Public License 2.0](https://www.eclipse.org/legal/epl-2.0/) | <https://github.com/eclipse-jdtls/eclipse.jdt.ls> |
| Eclipse JustJ OpenJDK JRE (full, stripped) | 25.0.5.1 | [GPLv2 with the Classpath Exception](https://openjdk.org/legal/gplv2+ce.html) | <https://eclipse.dev/justj/> |
| Project Lombok | 1.18.48 | [MIT](https://github.com/projectlombok/lombok/blob/master/LICENSE) | <https://github.com/projectlombok/lombok> |
| Debugger for Java (java-debug server 0.53.2) | 0.60.0 | [MIT](https://github.com/microsoft/vscode-java-debug/blob/main/LICENSE.txt) (extension), [EPL-1.0](https://github.com/microsoft/java-debug/blob/main/LICENSE.txt) (java-debug) | <https://github.com/microsoft/vscode-java-debug>, <https://github.com/microsoft/java-debug> |
| Test Runner for Java (server 0.43.1) | 0.47.0 | [MIT](https://github.com/microsoft/vscode-java-test/blob/main/LICENSE.txt) (extension); the JUnit and TestNG jars it carries are EPL-2.0, EPL-1.0 and Apache-2.0 | <https://github.com/microsoft/vscode-java-test> |
| Eclipse Temurin JDK (only when the person agrees to the offer for a project that needs a newer Java) | newest GA build of the Java version the project needs, as Adoptium's API names it (checked against the SHA-256 it publishes) | [GPLv2 with the Classpath Exception](https://openjdk.org/legal/gplv2+ce.html) | <https://adoptium.net> |

Coverage runs use JaCoCo's agent (`jacocoagent.jar`, EPL-2.0, <https://www.jacoco.org>) and JaCoCo core as shipped inside
the Test Runner for Java download; they are not bundled with this plugin.

The two extensions are downloaded as published on Open VSX (<https://open-vsx.org>); only the jars
under their `server/` folder are used, loaded into JDT LS as bundles. Their own third-party notices
are inside the downloaded packages.

JDT LS includes further Eclipse and third-party bundles (for example the Fernflower decompiler,
Apache License 2.0); their notices are in the downloaded JDT LS folder (`about.html`, `notice.html`
and each bundle under `plugins/`).

## Code and data from other projects

- `sourceIdentity` in `src/worker/files.ts` is adapted from JumpLens (<https://github.com/2589195970/jumplens>), under this license:

```text
MIT License

Copyright (c) 2026 2589195970

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

- Default values of several `java.*` settings (completion favorites and filtered types, null-analysis annotation lists) and the
  client-side command protocol follow Red Hat's vscode-java (<https://github.com/redhat-developer/vscode-java>, EPL-2.0);
  the code that implements them here is this plugin's own.

- `orca-types/` holds the TypeScript typings for Orca plugins, written by `orca plugin types` (Orca, <https://github.com/stablyai/orca>).
  They are used for type checking only and are not part of the running plugin. Under this license:

```text
MIT License

Copyright (c) 2026 Lovecast Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

Eclipse, Eclipse JustJ, Eclipse JDT and Eclipse Temurin are trademarks of the Eclipse Foundation. This plugin is
not affiliated with or endorsed by the Eclipse Foundation, Red Hat, Microsoft, or the Project Lombok authors.
