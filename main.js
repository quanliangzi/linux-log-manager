const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { NodeSSH } = require('node-ssh');
const AdmZip = require('adm-zip');

const MAX_CONCURRENT = 5;

function createWindow() {
    const win = new BrowserWindow({
        width: 950,
        height: 800,
        webPreferences: {
            contextIsolation: false,
            nodeIntegration: true,
            enableRemoteModule: false
        }
    });
    win.loadFile('index.html');
}

app.whenReady().then(createWindow);

function sanitizeFilename(str) {
    return str.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').replace(/^\.+$/, '_');
}

// ========================
// 功能 1: 查看并下载当前日志
// ========================
ipcMain.handle('view-current-logs', async (event, config) => {
    const { hosts, username, password, remoteLogDir, logPrefix, searchKey, localPath, port = 22 } = config;

    let logFile = logPrefix;
    if (!path.posix.isAbsolute(logPrefix)) {
        logFile = path.posix.join(remoteLogDir, logPrefix);
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16);
    const resultDir = path.join(localPath, `current_log_${timestamp}`);

    const results = [];
    let matchCount = 0;

    for (let i = 0; i < hosts.length; i += MAX_CONCURRENT) {
        const batch = hosts.slice(i, i + MAX_CONCURRENT);
        const promises = batch.map(host =>
            processCurrentLog({ host, username, password,port, logFile, searchKey, resultDir })
        );

        const batchResults = await Promise.allSettled(promises);

        batchResults.forEach((res, idx) => {
            const host = batch[idx];
            if (res.status === 'fulfilled') {
                results.push(res.value);
                if (res.value.status === '匹配') matchCount++;
            } else {
                results.push({ host, status: '失败', message: res.reason?.message || '未知错误', matches: '' });
            }
        });
    }

    let summary = `👁️ 当前日志查询与下载结果\n`;
    summary += `关键词: ${searchKey}\n日志文件: ${logFile}\n`;
    summary += `总计: ${hosts.length} 台 | 匹配并下载: ${matchCount}\n`;
    summary += `\n${'='.repeat(60)}\n\n`;

    results.forEach(r => {
        summary += `[${r.status}] ${r.host}\n`;
        if (r.matches) summary += `匹配内容:\n${r.matches.split('\n').map(l => '  ' + l).join('\n')}\n`;
        summary += `  → ${r.message}\n\n`;
    });

    return { summary, resultDir };
});

async function processCurrentLog({ host, username, password, port = 22, logFile, searchKey, resultDir }) {
    const ssh = new NodeSSH();
    const hostSafe = sanitizeFilename(host);
    const hostDir = path.join(resultDir, hostSafe);

    try {
        await ssh.connect({ host, username, password, port });

        const cmd = `grep -a '${searchKey}' ${logFile} 2>&1`;
        const res = await ssh.execCommand(cmd);
        const output = res.stdout.trim();

        if (output) {
            fs.mkdirSync(hostDir, { recursive: true });
            const filename = path.posix.basename(logFile);
            const localPath = path.join(hostDir, filename);
            await ssh.getFile(localPath, logFile);
            await ssh.dispose();
            return {
                host,
                status: '匹配',
                matches: output,
                message: `已下载至 ${localPath}`
            };
        } else {
            await ssh.dispose();
            return {
                host,
                status: '无匹配',
                matches: '',
                message: res.stderr.trim() || '无匹配内容'
            };
        }
    } catch (err) {
        try {
            await ssh.dispose();
        } catch (_) {
            // ignore dispose error
        }
        throw err;
    }
}

// ========================
// 功能 2: 查看并下载历史 .log.zip 日志
// ========================
ipcMain.handle('search-and-download-multi', async (event, config) => {
    const { hosts, username, password, localPath, logRoot, logDate, logType, searchKey, port = 22 } = config;

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16);
    const resultDir = path.join(localPath, `historical_log_${timestamp}`);
    fs.mkdirSync(resultDir, { recursive: true });

    const results = [];
    let successCount = 0;

    for (let i = 0; i < hosts.length; i += MAX_CONCURRENT) {
        const batch = hosts.slice(i, i + MAX_CONCURRENT);
        const promises = batch.map(host =>
            processHistoricalLog({
                host,
                username,
                password,
                port,
                logRoot,
                logDate,
                logType,
                searchKey,
                baseLocalPath: resultDir
            })
        );
        const batchResults = await Promise.allSettled(promises);

        batchResults.forEach((res, idx) => {
            const host = batch[idx];
            if (res.status === 'fulfilled') {
                results.push(res.value);
                if (res.value.status === '成功') successCount++;
            } else {
                results.push({ host, status: '失败', message: res.reason?.message || '连接失败', matches: '' });
            }
        });
    }

    let reportText = `📦 历史压缩日志提取报告\n`;
    reportText += `关键词: ${searchKey}\n`;
    reportText += `服务类型: ${logType} | 日期: ${logDate}\n`;
    reportText += `根目录: ${logRoot}\n`;
    reportText += `总计: ${hosts.length} 台 | 成功: ${successCount}\n`;
    reportText += `\n${'='.repeat(60)}\n\n`;

    results.forEach(r => {
        reportText += `[${r.status}] ${r.host}\n`;
        reportText += `  → ${r.message}\n`;
        if (r.matches) {
            reportText += r.matches.split('\n').map(line => `     ${line}`).join('\n') + '\n';
        }
        if (r.decompressedFiles && r.decompressedFiles.length > 0) {
            reportText += `  → 已解压: ${r.decompressedFiles.join(', ')}\n`;
        }
        reportText += '\n';
    });

    const reportPath = path.join(resultDir, `result_summary.txt`);
    fs.writeFileSync(reportPath, reportText, 'utf-8');

    return { summary: reportText, resultDir };
});

async function processHistoricalLog({
                                        host,
                                        username,
                                        password,
                                        port = 22,
                                        logRoot,
                                        logDate,
                                        logType,
                                        searchKey,
                                        baseLocalPath
                                    }) {
    const ssh = new NodeSSH();
    const hostSafe = sanitizeFilename(host);
    const hostLocalDir = path.join(baseLocalPath, hostSafe);

    const yearMonth = logDate.substring(0, 7); // e.g., "2025-11"
    const filenamePattern = `${logType}-${logDate}`; // e.g., "payengine-2025-11-13"

    const candidates = [
        { dir: `${logRoot}/${yearMonth}`, label: `${yearMonth} 子目录` },
        { dir: logRoot, label: `根目录` }
    ];

    let allMatches = '';
    let allFilesToDownload = [];
    let messages = [];

    try {
        await ssh.connect({ host, username, password, port });

        for (const { dir, label } of candidates) {
            // 🔧 修复：先检查匹配内容，再输出标记
            const grepCmd = `
                for f in "${dir}/${filenamePattern}"*.log.zip; do
                  if [ -f "\$f" ]; then
                    matches=$(unzip -p "\$f" 2>/dev/null | grep -a '${searchKey}')
                    if [ -n "$matches" ]; then
                      echo "===FILE:\$f==="
                      echo "$matches"
                    fi
                  fi
                done
              `;

            const grepRes = await ssh.execCommand(grepCmd);
            const output = grepRes.stdout.trim();

            if (output) {
                const blocks = output.split('===FILE:');
                let matches = '';
                const filesFound = new Set();

                for (let block of blocks) {
                    if (!block.trim()) continue;

                    const lines = block.split('\n').filter(line => line.trim() !== '');
                    if (lines.length === 0) continue;

                    // 第一行是 "文件路径==="
                    const fileLine = lines[0];
                    if (!fileLine.endsWith('===')) continue;

                    const remoteFile = fileLine.slice(0, -3); // 去掉末尾的 ===
                    const content = lines.slice(1).join('\n').trim();

                    if (content) {
                        filesFound.add(remoteFile);
                        matches += `[${path.basename(remoteFile)}]\n${content}\n\n`;
                    }
                }

                if (matches) {
                    allMatches += `[${label}]\n${matches}`;
                    allFilesToDownload.push(...Array.from(filesFound));
                    messages.push(`✅ ${label}: 找到 ${filesFound.size} 个匹配文件`);
                }
            } else {
                messages.push(`❌ ${label}: 无匹配`);
            }
        }

        if (allFilesToDownload.length === 0) {
            await ssh.dispose();
            return {
                host,
                status: '无匹配',
                message: messages.join('; '),
                matches: ''
            };
        }

        // 创建本地目录
        fs.mkdirSync(hostLocalDir, { recursive: true });

        // 下载文件
        await Promise.all(
            allFilesToDownload.map(async (remoteFile) => {
                const localName = path.basename(remoteFile);
                const localPath = path.join(hostLocalDir, localName);
                await ssh.getFile(localPath, remoteFile);
            })
        );

        await ssh.dispose();

        // 解压 .log.zip → .log
        const decompressedFiles = [];
        for (const file of fs.readdirSync(hostLocalDir)) {
            if (file.endsWith('.log.zip')) {
                const zipPath = path.join(hostLocalDir, file);
                const outputName = file.replace(/\.log\.zip$/, '.log');
                const outputPath = path.join(hostLocalDir, outputName);

                try {
                    const zip = new AdmZip(zipPath);
                    const entries = zip.getEntries();
                    if (entries.length > 0) {
                        const data = zip.readFile(entries[0]);
                        fs.writeFileSync(outputPath, data);
                    } else {
                        fs.writeFileSync(outputPath, '');
                    }
                    decompressedFiles.push(outputName);
                    fs.unlinkSync(zipPath);
                } catch (err) {
                    console.warn(`解压失败 ${file}:`, err.message);
                }
            }
        }

        return {
            host,
            status: '成功',
            message: messages.join('; ') + ` → 共下载 ${allFilesToDownload.length} 个文件`,
            matches: allMatches.trim(),
            decompressedFiles
        };

    } catch (error) {
        try {
            await ssh.dispose();
        } catch (_) {
            // ignore
        }
        throw error;
    }
}

ipcMain.handle('open-path', (event, dirPath) => {
    shell.openPath(dirPath);
});