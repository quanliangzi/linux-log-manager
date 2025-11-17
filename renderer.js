const { ipcRenderer } = require('electron');

// ✅ 严格对应：value 不带尾部斜杠
const LOG_TYPES = {
    "/var/logs/jems": [
        "cronjob", "order1", "oauth", "formatting", "version3", "account",
        "provider", "publiccallback", "ticketCode", "payengineCitic", "payengine",
        "report", "thirdpartycallback", "acqengine", "push", "thirdparty",
        "product", "orderpackage", "platform"
    ],
    "/var/logs/mall": [
        "promote", "cashier", "account", "kgbs", "member", "vr", "comment",
        "szhp", "order", "user", "searchcenter", "buriedpoint", "digitalcultural",
        "integral", "cart", "jljz", "lottery", "cms"
    ]
};

const ENV_PASSWORDS = {
    PRD: 'xZehd4yQXUv#2WMmgZAyj%#Fsu&%nZqn',
    UAT: 'QF&Ceb@MjCArjEJYF64z7Pf%7A8M4Lb8'
};

const ENV_PORTS = {
    PRD: 22,
    UAT: 65022
};

function updateLogOptions(rootId, targetId, { valueTransform } = {}) {
    const rootSelect = document.getElementById(rootId);
    const targetSelect = document.getElementById(targetId);
    if (!rootSelect || !targetSelect) return;

    const types = LOG_TYPES[rootSelect.value] || [];
    targetSelect.innerHTML = '';
    types.forEach(type => {
        const option = document.createElement('option');
        option.value = valueTransform ? valueTransform(type) : type;
        option.textContent = type;
        targetSelect.appendChild(option);
    });

    if (types.length > 0) {
        targetSelect.value = targetSelect.options[0].value;
    }
}

const updateHistoricalLogTypes = () => updateLogOptions('logRoot', 'logType');
const updateCurrentLogTypes = () => updateLogOptions('currentLogDir', 'currentLogFile', {
    valueTransform: (type) => `${type}.log`
});

function setDefaultDate() {
    const today = new Date().toISOString().split('T')[0];
    const dateInput = document.getElementById('logDate');
    if (dateInput) dateInput.value = today;
}

document.addEventListener('DOMContentLoaded', () => {
    setDefaultDate();
    updateHistoricalLogTypes();
    updateCurrentLogTypes();

    const historicalRoot = document.getElementById('logRoot');
    if (historicalRoot) {
        historicalRoot.addEventListener('change', updateHistoricalLogTypes);
    }
    const currentRoot = document.getElementById('currentLogDir');
    if (currentRoot) {
        currentRoot.addEventListener('change', updateCurrentLogTypes);
    }

    const envSelect = document.getElementById('envSelect');
    const passwordInput = document.getElementById('password');
    const applyEnvPassword = () => {
        if (!envSelect || !passwordInput) return;
        const pwd = ENV_PASSWORDS[envSelect.value];
        if (pwd) {
            passwordInput.value = pwd;
        }
    };
    if (envSelect) {
        envSelect.addEventListener('change', applyEnvPassword);
        applyEnvPassword();
    }
});

function parseHosts(input) {
    if (!input) return [];
    return input
        .split(/[\n,，\s]+/)
        .map(h => h.trim())
        .filter(h => h && !h.startsWith('#'));
}

window.viewCurrentLogs = async function () {
    const rawHosts = document.getElementById('host').value;
    const hosts = parseHosts(rawHosts);
    if (hosts.length === 0) return alert('❌ 请至少输入一个服务器地址！');

    const env = document.getElementById('envSelect')?.value || 'PRD';
    const port = ENV_PORTS[env] || 22;

    const config = {
        hosts,
        username: document.getElementById('username').value.trim(),
        password: document.getElementById('password').value,
        remoteLogDir: document.getElementById('currentLogDir').value,
        logPrefix: document.getElementById('currentLogFile').value,
        searchKey: document.getElementById('currentSearchKey').value.trim(),
        localPath: document.getElementById('localPath').value.trim(),
        port
    };

    const required = ['username', 'password', 'remoteLogDir', 'logPrefix', 'searchKey', 'localPath'];
    for (const field of required) {
        if (!config[field]) {
            return alert(`❌ 请填写“${field}”字段！`);
        }
    }

    const resultDiv = document.getElementById('result');
    resultDiv.textContent = `⏳ 正在查询当前日志...`;

    try {
        const result = await ipcRenderer.invoke('view-current-logs', config);
        console.log('result', result);
        resultDiv.innerHTML = `<pre>${result.summary}</pre>`;
        if (confirm(`✅ 完成！是否打开结果目录？\n${result.resultDir}`)) {
            ipcRenderer.invoke('open-path', result.resultDir);
        }
    } catch (err) {
        resultDiv.textContent = `⚠️ 错误: ${err.message}`;
    }
};

window.searchHistoricalLogs = async function () {
    const rawHosts = document.getElementById('host').value;
    const hosts = parseHosts(rawHosts);
    if (hosts.length === 0) return alert('❌ 请至少输入一个服务器地址！');

    const env = document.getElementById('envSelect')?.value || 'PRD';
    const port = ENV_PORTS[env] || 22;

    const logRoot = document.getElementById('logRoot').value.trim();
    const logDate = document.getElementById('logDate').value;
    const logType = document.getElementById('logType').value.trim();
    const searchKey = document.getElementById('historicalSearchKey').value.trim();
    const localPath = document.getElementById('localPath').value.trim();
    const username = document.getElementById('username').value.trim();
    const password = document.getElementById('password').value;

    if (!logDate) return alert('❌ 请选择日志日期！');
    if (!logType) return alert('❌ 请选择日志类型！');
    if (!searchKey) return alert('❌ 请输入搜索关键词！');
    if (!localPath) return alert('❌ 请输入本地保存路径！');

    const config = {
        hosts,
        username,
        password,
        localPath,
        logRoot,
        logDate,
        logType,
        searchKey,
        port
    };

    const resultDiv = document.getElementById('result');
    resultDiv.textContent = `⏳ 正在检索 ${logRoot} 中 ${logDate} 的 ${logType} 日志...`;

    try {
        const result = await ipcRenderer.invoke('search-and-download-multi', config);
        resultDiv.innerHTML = `<pre>${result.summary}</pre>`;
        if (confirm(`✅ 完成！是否打开结果目录？\n${result.resultDir}`)) {
            ipcRenderer.invoke('open-path', result.resultDir);
        }
    } catch (err) {
        console.error(err);
        resultDiv.textContent = `⚠️ 错误: ${err.message}`;
    }
};