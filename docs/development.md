[← 返回 README](../README.md) · **简体中文** | [English](development.en.md)

# 开发

```sh
npm test               # 纯函数、示例扩展在宿主包装里编译激活、补丁打到官方 0.1.17、asar 读回、注册表哈希
node tests/verify.cjs "/path/to/T3 Code (Beta).app"  # 本机官方版不是 0.1.17 时，指定一个 0.1.17 的 app 跑补丁检查
node lib/build.cjs     # 重新生成 registry/index.json
```

本仓库只有宿主（补丁、`host` 接口、设置页、市场）和示例扩展。扩展各自在自己的仓库里开发、测试和发版，按[发布扩展](publishing.md)的流程走，宿主这边不用跟着改。

示例扩展里 `examples/hello-badge` 放在市场里；`examples/ui-tour` 只给开发者对照，改了界面接口时一起改，测试会检查它用到了每个位置。

改宿主接口：先在本仓库加接口（连同 `types/t3x.d.ts` 和 `docs/ui.md`）、提高 `host/pure.js` 的 `API_VERSION` 并发布，再让用到新接口的扩展把 `apiVersion` 改成新值。

## 发版

先改 `package.json` 的 `version` 并提交，再：

```sh
git tag vX.Y.Z && git push origin main vX.Y.Z   # 版本号要和 package.json 一致
d=$(mktemp -d) && git -c core.autocrlf=false archive --format=tar.gz --prefix=t3code-extensions/ -o "$d/t3code-extensions.tar.gz" vX.Y.Z &&
  gh release create vX.Y.Z "$d/t3code-extensions.tar.gz" --verify-tag --title vX.Y.Z --notes "…"
gh api --paginate repos/ZiHao256/t3code-extensions/releases -q '.[] | [.tag_name, ([.assets[] | select(.name == "t3code-extensions.tar.gz") | .download_count][0] // "N/A")] | @tsv'   # 各版本的下载次数，N/A 是没传附件
```

附件的名字不能改，README 的安装命令和应用内更新（0.14.3 起）都按它下载。应用内更新会核对包头里的提交号（`git archive` 对标签打包时自动写上），对不上、没有附件、下不了或者 30 秒没下完时，改下 GitHub 按提交号打的源码包，不影响更新。次数是附件下载的次数，不是人数，也分不出新装和更新；源码包的下载、从 0.14.2 及更早版本的更新不算在内。
