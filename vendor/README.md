# PrismDesign 1.1.0

The player uses the optional media package from the [official GitHub release](https://github.com/CRACKRAMMER/PrismDesign/releases/tag/v1.1.0). The archive contains the transport controls, video actions and compact audio player. The workspace resolves it via a local file dependency. Installation needs neither an npm publication of this package nor a checkout of PrismDesign.

| GitHub asset or archive member | SHA-256 |
| --- | --- |
| `prism-design-1.1.0.tar.gz` | `0ed049e7259e9440b2ff814c871efe8921c4851118da96c54716763516621e41` |
| `crackrammer-prism-design-media-1.1.0.tgz` | `54f04764084c6a5df1905ba9f117087238c93f1ddb14b46574d75f087efdaf28` |

To reproduce the check, download the release assets into a fresh directory and compare the nested package directly to the vendored bytes.

```sh
dir=$(mktemp -d)
gh release download v1.1.0 -R CRACKRAMMER/PrismDesign -p prism-design-1.1.0.tar.gz -p SHA256SUMS -D "$dir"
archive="$dir/prism-design-1.1.0.tar.gz"
echo "0ed049e7259e9440b2ff814c871efe8921c4851118da96c54716763516621e41  $archive" | sha256sum -c -
tar -xOzf "$archive" crackrammer-prism-design-media-1.1.0.tgz | cmp - vendor/crackrammer-prism-design-media-1.1.0-54f0476408.tgz
node scripts/verify-prism.mjs
```

The package is unmodified. The filename includes its digest prefix to distinguish local file dependencies in pnpm. See [PrismDesign license](PrismDesign-LICENSE).
