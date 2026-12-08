# 刷中文：设置步骤

整体结构：

```
电脑：抖音下载器 → tools/process.py（压缩 + 字幕 + 拼音 + 词义）→ library/
Google Drive：私人文件夹 ShuaZhongwen（放 library/ 里的所有文件）
GitHub Pages：网站本身（app/ 文件夹），手机浏览器打开，登录 Google 后从 Drive 读取视频
```

视频和字幕**不会**上传到 GitHub（见 `.gitignore`），只放在你自己的 Drive 里。

---

## 1. 把视频放进 Google Drive

1. 打开 <https://drive.google.com>，在"我的云端硬盘"根目录新建文件夹，名字必须是 **ShuaZhongwen**。
2. 打开电脑上的 `D:\Commercial\shua-zhongwen\library\`，**全选里面的文件**（.mp4、.jpg、.json，包括 catalog.json），拖进这个文件夹。
   - 只拖文件，不要拖 library 文件夹本身。
3. 不要把文件夹设成"知道链接的任何人可查看"，保持私人即可。

以后加了新视频，重新上传新文件和新的 `catalog.json`（替换旧的）。

## 2. 在 Google Cloud 创建登录用的 Client ID（免费）

1. 打开 <https://console.cloud.google.com>，用同一个 Google 账号登录，新建项目，名字随意（例如 shua-zhongwen）。
2. 左上菜单 → **APIs & Services → Library**，搜索 **Google Drive API**，点 **Enable（启用）**。
3. 菜单 → **Google Auth Platform**（或 **OAuth consent screen**）：
   - App name：刷中文；User support email：你的邮箱
   - Audience：**External**
   - 在 **Test users** 里添加你自己的 Gmail 地址
   - 应用保持在 **Testing** 状态就行，不需要提交审核
4. **Clients → Create client**：
   - Application type：**Web application**
   - Authorized JavaScript origins 添加两个：
     - `https://你的GitHub用户名.github.io`
     - `http://localhost:8780`
5. 复制生成的 **Client ID**（以 `.apps.googleusercontent.com` 结尾），填进 `app/config.js` 的 `googleClientId`。

Client ID 不是密码，放在公开网站里是正常的；只有你加的测试用户能登录。

## 3. 发布到 GitHub Pages

1. 登录 <https://github.com>，新建仓库 **shua-zhongwen**（Public；免费账号的 Pages 需要公开仓库，里面只有网站代码，没有视频）。
2. 把仓库地址告诉 Claude，Claude 会帮你提交并推送。第一次推送时 Windows 会弹出 GitHub 登录窗口，由你自己登录。
3. 仓库 → **Settings → Pages → Build and deployment → Source** 选 **GitHub Actions**。
4. 几分钟后网站地址是：`https://你的GitHub用户名.github.io/shua-zhongwen/`

## 4. 在手机上使用

1. 手机 Chrome 打开上面的网址，进入"设置"→"用 Google 登录"。
   - 会看到"Google 尚未验证此应用"，点 **继续**（这是你自己的应用，测试状态下都会这样提示）。
2. Chrome 菜单 → **添加到主屏幕**，以后像普通 App 一样从桌面打开。
3. 看过的视频会缓存在手机里（最多 60 个），重复看不耗流量。

## 5. 加新视频（在电脑上）

```powershell
# 1) 下载（抖音下载器技能，一次一个账户）
$env:PYTHONUTF8=1; $env:PATH="$HOME\.claude\skills\douyin-batch-download\.venv\Scripts;$env:PATH"
python "$HOME\.claude\skills\douyin-batch-download\scripts\pw-download.py" "<抖音主页链接>" --max 20 --headless

# 2) 压缩 + 识别字幕 + 拼音 + 词义
cd D:\Commercial\shua-zhongwen
$env:PYTHONUTF8=1; python tools\process.py "$HOME\Downloads\抖音视频下载\<博主昵称>"
```

3) 英文整句翻译和字幕纠错：让 Claude 读新的 `library/*.json`，写一个 `data/translations-*.json`，再运行
`python tools\apply_translations.py data\translations-xxx.json`。
4) 把新文件上传到 Drive 的 ShuaZhongwen 文件夹（第 1 步）。

在电脑上预览：`python -m http.server 8780 --directory D:\Commercial\shua-zhongwen`，打开 <http://localhost:8780/app/>（这时直接读本地 library，不用登录）。
