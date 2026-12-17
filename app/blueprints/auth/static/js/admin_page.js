/* Moved out of templates/admin.html (was inline). */
async function adminIssueApiKey(email, btn) {
    if (!confirm(`Assign / reset API key for ${email}?\nThe old key will be immediately invalidated.`)) return;
    btn.disabled = true;
    const origText = btn.innerHTML;
    btn.textContent = '…';
    try {
        const r = await fetch('/admin/api-key/issue', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({email})
        });
        const d = await r.json();
        if (d.success && d.api_key) {
            showApiKeyOnceAdmin(email, d.api_key);
        } else if (d.success) {
            showNotification(`API key assigned for ${email}`, 'success');
            setTimeout(() => location.reload(), 800);
        } else {
            showNotification(d.error || 'Failed', 'error');
            btn.disabled = false; btn.innerHTML = origText;
        }
    } catch(e) {
        showNotification('Network error', 'error');
        btn.disabled = false; btn.innerHTML = origText;
    }
}

async function adminRevokeApiKey(email, btn) {
    if (!confirm(`Revoke API key for ${email}? This cannot be undone.`)) return;
    btn.disabled = true;
    try {
        const r = await fetch('/admin/api-key/revoke', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({email})
        });
        const d = await r.json();
        if (d.success) {
            showNotification(`API key revoked for ${email}`, 'success');
            setTimeout(() => location.reload(), 800);
        } else {
            showNotification(d.error || 'Failed', 'error');
            btn.disabled = false;
        }
    } catch(e) {
        showNotification('Network error', 'error');
        btn.disabled = false;
    }
}

async function adminDismissApiKeyRequest(email, btn) {
    if (!confirm(`Dismiss the API key request from ${email} without issuing a key?`)) return;
    btn.disabled = true;
    try {
        const r = await fetch('/admin/api-key/revoke', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({email})
        });
        const d = await r.json();
        if (d.success) {
            showNotification(`Request dismissed for ${email}`, 'success');
            setTimeout(() => location.reload(), 800);
        } else {
            showNotification(d.error || 'Failed', 'error');
            btn.disabled = false;
        }
    } catch(e) {
        showNotification('Network error', 'error');
        btn.disabled = false;
    }
}

