// INTERACTX Core Logic

let cy; // Cytoscape instance
let currentAnalysis = null;
let currentHistoryId = null;
let preferredLanguage = localStorage.getItem('interactx.lang') || 'Tamil';
const API_BASE_URL = (window.location.port === '3000' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'))
    ? '/api'
    : 'http://localhost:3000/api';
let csrfToken = null;
let sessionId = localStorage.getItem('interactx.sid') || null;
let currentUser = null;
let authMode = 'login';

// Initialize App
document.addEventListener('DOMContentLoaded', () => {
    populateDropdowns();
    document.getElementById('analyzeBtn').addEventListener('click', handleAnalysis);
    document.getElementById('auth-form').addEventListener('submit', handleAuthSubmit);
    const swapBtn = document.getElementById('swapBtn');
    if (swapBtn) swapBtn.addEventListener('click', swapMedicines);
    const selectA = document.getElementById('drugA');
    const selectB = document.getElementById('drugB');
    if (selectA) selectA.addEventListener('change', () => updateMedicineHint('drugA', 'drugA-selected-info', 'Select first medicine'));
    if (selectB) selectB.addEventListener('change', () => updateMedicineHint('drugB', 'drugB-selected-info', 'Select second medicine'));
    const langSelect = document.getElementById('easy-language-select');
    if (langSelect) {
        langSelect.value = preferredLanguage;
        langSelect.addEventListener('change', handleLanguageChange);
    }
    initializeAuth();
});

// Navigation
function showSection(sectionId, event) {
    if (event) event.preventDefault();
    document.querySelectorAll('.view-section').forEach(sec => {
        sec.classList.remove('active');
        sec.style.display = sec.id === sectionId ? 'block' : 'none';
    });
    const activeSection = document.getElementById(sectionId);
    if (activeSection) activeSection.classList.add('active');

    document.querySelectorAll('.nav-links a').forEach(link => link.classList.remove('active'));
    if (event?.target?.closest) {
        const clickedLink = event.target.closest('a');
        if (clickedLink) clickedLink.classList.add('active');
    } else {
        const navMap = { dashboard: 'nav-dashboard', about: 'nav-about', history: 'nav-history' };
        const navLink = document.getElementById(navMap[sectionId]);
        if (navLink) navLink.classList.add('active');
    }
}

async function ensureCsrfToken(forceRefresh = false) {
    if (csrfToken && !forceRefresh) return csrfToken;
    let response;
    const headers = {};
    if (sessionId) headers['x-session-id'] = sessionId;
    try {
        response = await fetch(`${API_BASE_URL}/auth/csrf`, { headers, credentials: 'include' });
    } catch (_err) {
        throw new Error('Cannot connect to the INTERACTX backend at http://localhost:3000. Please start the backend server and open http://localhost:3000 in your browser.');
    }
    if (!response.ok) throw new Error('Unable to start a secure session.');
    const payload = await response.json();
    csrfToken = payload.csrfToken;
    if (payload.sessionId) {
        sessionId = payload.sessionId;
        localStorage.setItem('interactx.sid', sessionId);
    }
    return csrfToken;
}

async function apiRequest(path, options = {}, retriedCsrf = false) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = { ...(options.headers || {}) };
    if (sessionId) headers['x-session-id'] = sessionId;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        headers['x-csrf-token'] = await ensureCsrfToken();
        if (sessionId) headers['x-session-id'] = sessionId;
    }
    let response;
    try {
        response = await fetch(`${API_BASE_URL}${path}`, { ...options, method, headers, credentials: 'include' });
    } catch (_err) {
        throw new Error('Cannot connect to the INTERACTX backend at http://localhost:3000. Please start the backend server and open http://localhost:3000 in your browser.');
    }
    if (response.status === 403 && !retriedCsrf && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        csrfToken = null;
        await ensureCsrfToken(true);
        return apiRequest(path, options, true);
    }
    return response;
}

async function initializeAuth() {
    try {
        await ensureCsrfToken();
        const response = await apiRequest('/auth/me');
        if (response.ok) currentUser = (await response.json()).data.user;
    } catch (_error) {
        currentUser = null;
    }
    renderAuthState();
}

function renderAuthState() {
    document.getElementById('login-nav').style.display = currentUser ? 'none' : '';
    document.getElementById('register-nav').style.display = currentUser ? 'none' : '';
    document.getElementById('logout-nav').style.display = currentUser ? '' : 'none';
    document.getElementById('history-nav').style.display = currentUser ? '' : 'none';
    document.getElementById('user-nav').style.display = currentUser ? '' : 'none';
    document.getElementById('user-email-badge').textContent = currentUser ? currentUser.email : '';
}

function showAuthForm(mode = 'login', event) {
    if (event) event.preventDefault();
    authMode = mode;
    const registering = mode === 'register';
    document.getElementById('auth-title').textContent = registering ? 'Create your account' : 'Welcome back';
    document.getElementById('auth-subtitle').textContent = registering ? 'Register to keep analyses private and available only to you.' : 'Sign in to run and save your private analyses.';
    document.getElementById('auth-submit').textContent = registering ? 'REGISTER' : 'LOGIN';
    document.getElementById('auth-password').autocomplete = registering ? 'new-password' : 'current-password';
    document.getElementById('auth-switch').textContent = registering ? 'Already have an account? Login' : 'Need an account? Register';
    document.getElementById('auth-message').textContent = '';
    showSection('auth');
}

function toggleAuthMode() {
    showAuthForm(authMode === 'login' ? 'register' : 'login');
}

async function handleAuthSubmit(event) {
    event.preventDefault();
    const message = document.getElementById('auth-message');
    const email = document.getElementById('auth-email').value.trim();
    const password = document.getElementById('auth-password').value;
    message.textContent = '';
    if (!email || !email.includes('@')) {
        message.textContent = 'Please enter a valid email address.';
        return;
    }
    if (password.length < 12) {
        message.textContent = 'Password must be at least 12 characters long.';
        return;
    }
    try {
        const response = await apiRequest(`/auth/${authMode}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password })
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error?.message || 'Authentication failed.');
        currentUser = payload.data.user;
        csrfToken = payload.data.csrfToken;
        if (payload.data.sessionId) {
            sessionId = payload.data.sessionId;
            localStorage.setItem('interactx.sid', sessionId);
        }
        renderAuthState();
        document.getElementById('auth-form').reset();
        showSection('dashboard');
    } catch (error) {
        message.textContent = error.message;
    }
}

async function logout(event) {
    if (event) event.preventDefault();
    try {
        await apiRequest('/auth/logout', { method: 'POST' });
    } finally {
        currentUser = null;
        csrfToken = null;
        sessionId = null;
        localStorage.removeItem('interactx.sid');
        renderAuthState();
        await initializeAuth();
        showSection('dashboard');
    }
}

// Populate Medicine Dropdowns (A–Z)
function populateDropdowns() {
    const selectA = document.getElementById('drugA');
    const selectB = document.getElementById('drugB');
    const sortedDrugs = [...database].sort((a, b) => a.name.localeCompare(b.name));

    sortedDrugs.forEach(drug => {
        if (selectA) {
            const optionA = document.createElement('option');
            optionA.value = drug.id;
            optionA.textContent = drug.name;
            selectA.appendChild(optionA);
        }
        if (selectB) {
            const optionB = document.createElement('option');
            optionB.value = drug.id;
            optionB.textContent = drug.name;
            selectB.appendChild(optionB);
        }
    });
}

function updateMedicineHint(selectId, hintId, defaultText) {
    const id = document.getElementById(selectId)?.value || '';
    const hintEl = document.getElementById(hintId);
    if (!hintEl) return;
    if (!id) {
        hintEl.textContent = defaultText;
        return;
    }
    const matched = database.find(d => d.id === id);
    hintEl.textContent = matched ? `${matched.name} (${matched.class})` : defaultText;
}

function swapMedicines() {
    const selectA = document.getElementById('drugA');
    const selectB = document.getElementById('drugB');
    if (!selectA || !selectB) return;
    const temp = selectA.value;
    selectA.value = selectB.value;
    selectB.value = temp;
    updateMedicineHint('drugA', 'drugA-selected-info', 'Select first medicine');
    updateMedicineHint('drugB', 'drugB-selected-info', 'Select second medicine');
}

function resetAnalysis() {
    const selectA = document.getElementById('drugA');
    const selectB = document.getElementById('drugB');
    if (selectA) selectA.value = '';
    if (selectB) selectB.value = '';
    updateMedicineHint('drugA', 'drugA-selected-info', 'Select first medicine');
    updateMedicineHint('drugB', 'drugB-selected-info', 'Select second medicine');
    document.getElementById('error-msg').innerText = '';
    document.getElementById('results').style.display = 'none';
    document.getElementById('dashboard').style.display = 'block';
    if(cy) cy.destroy();
}

async function handleAnalysis() {
    const idA = document.getElementById('drugA')?.value || '';
    const idB = document.getElementById('drugB')?.value || '';
    const errorMsg = document.getElementById('error-msg');

    if (!idA || !idB) {
        errorMsg.innerText = "Please select both Medicine A and Medicine B.";
        return;
    }
    if (idA === idB) {
        errorMsg.innerText = "Please select two different medicines to analyze relationships.";
        return;
    }
    if (!currentUser) {
        errorMsg.innerText = 'Please sign in before running an analysis.';
        showAuthForm('login');
        return;
    }

    errorMsg.innerText = "";
    
    // UI Transitions
    document.getElementById('dashboard').style.display = 'none';
    document.getElementById('loading').style.display = 'block';

    try {
        const language = document.getElementById('easy-language-select')?.value || preferredLanguage;
        const response = await apiRequest('/interactions/analyze', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ drugAId: idA, drugBId: idB, language })
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error?.message || 'Analysis API request failed');
        const { data } = payload;
        showSection('results');
        currentAnalysis = normalizeApiAnalysis(data);
        currentHistoryId = data.historyId || null;
        updateUI();
        renderEasyExplanation(data.easyExplanation);
        renderResearchExplanation(data.researchExplanation || data.aiExplanation);
        renderResearchEvidence(data.research);
        renderNetwork(data.network);
    } catch (error) {
        document.getElementById('loading').style.display = 'none';
        document.getElementById('results').style.display = 'none';
        document.getElementById('dashboard').style.display = 'block';
        errorMsg.innerText = error.message || 'Analysis could not be completed. Please try again.';
    }
}

function normalizeApiAnalysis(analysis) {
    return {
        drugA: analysis.drugs[0],
        drugB: analysis.drugs[1],
        sharedTargets: analysis.sharedTargets,
        sharedPathways: analysis.sharedPathways,
        enzymeInteractions: analysis.enzymeInteractions.map(item => ({
            enzyme: item.enzyme,
            d1Role: `${analysis.drugs[0].name}: ${item.drugARole}`,
            d2Role: `${analysis.drugs[1].name}: ${item.drugBRole}`,
            isInteraction: item.potentiallyActionable
        }))
    };
}

function runBiologicalAnalysis(drugA, drugB) {
    // 1. Find Overlaps
    const sharedTargets = drugA.targets.filter(t => drugB.targets.includes(t));
    const sharedPathways = drugA.pathways.filter(p => drugB.pathways.includes(p));
    
    // Find enzyme interactions (One inhibits/induces, the other is a substrate)
    let enzymeInteractions = [];
    
    const checkEnzymes = (d1, d2) => {
        d1.enzymes.forEach(e1 => {
            d2.enzymes.forEach(e2 => {
                if (e1.name === e2.name) {
                    enzymeInteractions.push({
                        enzyme: e1.name,
                        d1Role: `${d1.name}: ${e1.role}`,
                        d2Role: `${d2.name}: ${e2.role}`,
                        isInteraction: (e1.role.includes("Inhibitor") || e2.role.includes("Inhibitor")) && 
                                       (e1.role.includes("Substrate") || e2.role.includes("Substrate") || e1.role.includes("activation") || e2.role.includes("activation"))
                    });
                }
            });
        });
    };
    
    checkEnzymes(drugA, drugB);

    // Filter unique enzyme interactions
    const uniqueEnzymes = [...new Map(enzymeInteractions.map(item => [item.enzyme, item])).values()];

    currentAnalysis = {
        drugA, drugB, sharedTargets, sharedPathways, enzymeInteractions: uniqueEnzymes
    };

    updateUI();
    renderNetwork();
}

function updateUI() {
    const { drugA, drugB, sharedTargets, sharedPathways, enzymeInteractions } = currentAnalysis;

    // Summary Flow
    document.getElementById('summary-drugA').innerText = drugA.name;
    document.getElementById('summary-drugB').innerText = drugB.name;

    // Status logic
    const statusContainer = document.getElementById('interaction-status');
    const isMajorInteraction = enzymeInteractions.some(e => e.isInteraction);
    const hasOverlap = sharedTargets.length > 0 || sharedPathways.length > 0;

    if (isMajorInteraction) {
        statusContainer.innerHTML = `
            <div class="status-badge badge-high">High Evidence</div>
            <h4>Potential Pharmacokinetic Interaction</h4>
            <p>Metabolic enzyme interference detected.</p>`;
    } else if (hasOverlap) {
        statusContainer.innerHTML = `
            <div class="status-badge badge-moderate">Moderate Evidence</div>
            <h4>Pharmacodynamic Relationship</h4>
            <p>Shared biological targets or pathways detected.</p>`;
    } else {
        statusContainer.innerHTML = `
            <div class="status-badge badge-none">No Known Direct Overlap</div>
            <h4>Independent Mechanisms</h4>
            <p>Medicines operate on distinct biological pathways.</p>`;
    }

    // Comparison Table
    document.getElementById('table-drugA-name').innerText = drugA.name;
    document.getElementById('table-drugB-name').innerText = drugB.name;
    document.getElementById('comparison-body').innerHTML = `
        <tr>
            <td>Targets</td>
            <td>${drugA.targets.length}</td>
            <td>${drugB.targets.length}</td>
            <td>${sharedTargets.length > 0 ? `<span style="color:var(--primary)">${sharedTargets.length} Shared</span>` : '0'}</td>
        </tr>
        <tr>
            <td>Metabolic Enzymes</td>
            <td>${drugA.enzymes.length}</td>
            <td>${drugB.enzymes.length}</td>
            <td>${enzymeInteractions.length > 0 ? `<span style="color:var(--primary)">${enzymeInteractions.length} Related</span>` : '0'}</td>
        </tr>
        <tr>
            <td>Pathways</td>
            <td>${drugA.pathways.length}</td>
            <td>${drugB.pathways.length}</td>
            <td>${sharedPathways.length > 0 ? `<span style="color:var(--primary)">${sharedPathways.length} Shared</span>` : '0'}</td>
        </tr>
    `;

    // Biological Relationship Cards
    const cardsContainer = document.getElementById('relationship-cards');
    cardsContainer.innerHTML = '';

    if (sharedTargets.length > 0) {
        cardsContainer.innerHTML += `
            <div class="rel-card rel-target glass-panel">
                <h4><i class="fa-solid fa-bullseye"></i> Target Overlap</h4>
                <p>Both medicines are associated with <strong>${sharedTargets.join(', ')}</strong>. This may lead to synergistic or additive biological effects at the receptor level.</p>
            </div>`;
    }
    
    enzymeInteractions.forEach(ei => {
        cardsContainer.innerHTML += `
            <div class="rel-card rel-enzyme glass-panel">
                <h4><i class="fa-solid fa-flask"></i> Enzyme Relationship (${ei.enzyme})</h4>
                <p>${ei.d1Role}</p>
                <p>${ei.d2Role}</p>
                ${ei.isInteraction ? `<p class="mt-2" style="color:var(--warning); font-size:12px;"><strong>Biological Effect:</strong> One medicine may alter the concentration or activation of the other in the body.</p>` : ''}
            </div>`;
    });

    if (sharedPathways.length > 0) {
        cardsContainer.innerHTML += `
            <div class="rel-card rel-pathway glass-panel">
                <h4><i class="fa-solid fa-network-wired"></i> Pathway Overlap</h4>
                <p>Both influence the <strong>${sharedPathways[0]}</strong> pathway. This indicates a broader systemic relationship beyond individual molecular targets.</p>
            </div>`;
    }

    if(sharedTargets.length === 0 && enzymeInteractions.length === 0 && sharedPathways.length === 0) {
         cardsContainer.innerHTML = `
            <div class="rel-card glass-panel">
                <h4>No Shared Biological Links Detected</h4>
                <p>Based on the current dataset, these medicines do not share primary targets, major metabolic enzymes, or primary biological pathways.</p>
            </div>`;
    }

    // The research service and dual AI services replace these placeholders before results are shown.
    const evidenceList = document.getElementById('evidence-list');
    evidenceList.textContent = 'Loading retrieved research…';

    const easyMeta = document.getElementById('easy-ai-meta');
    if (easyMeta) easyMeta.style.display = 'none';
    document.getElementById('easy-ai-text').textContent = 'Loading Easy Biological Explanation…';

    const aiMeta = document.getElementById('ai-meta');
    if (aiMeta) aiMeta.style.display = 'none';
    document.getElementById('ai-text').textContent = 'Loading Research-Oriented Biological Explanation…';
}

async function handleLanguageChange(event) {
    const newLang = event.target.value;
    preferredLanguage = newLang;
    localStorage.setItem('interactx.lang', newLang);

    if (!currentAnalysis || !currentUser) return;
    const easyBox = document.getElementById('easy-ai-text');
    easyBox.innerHTML = `<em><i class="fa-solid fa-spinner fa-spin"></i> Translating Easy Biological Explanation to ${newLang}...</em>`;

    try {
        const response = await apiRequest('/ai/easy-explanation', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                drugAId: currentAnalysis.drugA.id,
                drugBId: currentAnalysis.drugB.id,
                language: newLang,
                historyId: currentHistoryId
            })
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error?.message || 'Unable to switch language.');
        renderEasyExplanation(payload.data);
    } catch (error) {
        easyBox.replaceChildren();
        const errP = document.createElement('p');
        errP.className = 'research-warning';
        errP.textContent = error.message || 'Could not update language.';
        easyBox.appendChild(errP);
    }
}

function renderEasyExplanation(easy) {
    const easyBox = document.getElementById('easy-ai-text');
    const easyMeta = document.getElementById('easy-ai-meta');
    easyBox.replaceChildren();

    if (easyMeta) {
        if (easy?.provider && easy?.model) {
            easyMeta.textContent = `${easy.provider} · ${easy.model}${easy.cached ? ' (cached)' : ''}`;
            easyMeta.style.display = 'inline-block';
        } else {
            easyMeta.style.display = 'none';
        }
    }

    if (!easy || easy.status !== 'ready') {
        const notice = document.createElement('p');
        notice.className = 'research-warning';
        notice.textContent = easy?.message || 'Easy Biological Explanation is currently unavailable.';
        easyBox.appendChild(notice);
        return;
    }

    const langSelect = document.getElementById('easy-language-select');
    if (langSelect && easy.language) langSelect.value = easy.language;

    const buildLangCard = (titleText, block) => {
        const card = document.createElement('div');
        card.className = 'easy-lang-card';
        const heading = document.createElement('h4');
        heading.textContent = titleText;
        card.appendChild(heading);

        const fields = [
            ['What Happens Together', block?.whatHappens],
            ['Why This Occurs', block?.whyItOccurs],
            ['Biological Processes Involved', block?.biologicalProcesses],
            ['How It Affects the Body', block?.bodyEffect],
            ['Simple Analogy', block?.analogy]
        ];
        fields.forEach(([labelText, valueText]) => {
            if (!valueText) return;
            const item = document.createElement('div');
            item.className = 'easy-qa-item';
            const label = document.createElement('span');
            label.className = 'easy-qa-label';
            label.textContent = labelText;
            const p = document.createElement('p');
            p.textContent = valueText;
            item.append(label, p);
            card.appendChild(item);
        });
        return card;
    };

    const grid = document.createElement('div');
    grid.className = 'easy-bilingual-grid';
    grid.appendChild(buildLangCard('English (Simple)', easy.english));
    grid.appendChild(buildLangCard(`${easy.translated?.language || easy.language || 'Selected Language'}`, easy.translated));
    easyBox.appendChild(grid);

    const note = document.createElement('p');
    note.className = 'explanation-note';
    note.textContent = 'Educational overview only — not medical advice. Consult a doctor or pharmacist before changing medications.';
    easyBox.appendChild(note);
}

function renderResearchExplanation(ai) {
    const aiBox = document.getElementById('ai-text');
    const aiMeta = document.getElementById('ai-meta');
    aiBox.replaceChildren();

    if (aiMeta) {
        if (ai?.provider && ai?.model) {
            aiMeta.textContent = `${ai.provider} · ${ai.model}${ai.cached ? ' (cached)' : ''}`;
            aiMeta.style.display = 'inline-block';
        } else {
            aiMeta.style.display = 'none';
        }
    }

    if (!ai || ai.status !== 'ready') {
        const notice = document.createElement('p');
        notice.className = 'research-warning';
        notice.textContent = ai?.message || 'Research-Oriented Biological Explanation is currently unavailable. Review the retrieved research papers below.';
        aiBox.appendChild(notice);
        return;
    }

    const addSection = (headingText, paragraphs) => {
        const valid = paragraphs.filter(Boolean);
        if (!valid.length) return;
        const section = document.createElement('div');
        section.className = 'ai-section';
        const heading = document.createElement('h4');
        heading.textContent = headingText;
        section.appendChild(heading);
        valid.forEach((text) => {
            const p = document.createElement('p');
            p.textContent = text;
            section.appendChild(p);
        });
        aiBox.appendChild(section);
    };

    const typeBadge = document.createElement('p');
    const strongType = document.createElement('strong');
    strongType.textContent = ai.interactionType || 'Biological Analysis';
    typeBadge.appendChild(strongType);
    aiBox.appendChild(typeBadge);

    if (ai.summary) {
        const summaryP = document.createElement('p');
        summaryP.textContent = ai.summary;
        aiBox.appendChild(summaryP);
    }

    const mechanismParagraphs = String(ai.molecularMechanism || ai.biologicalMechanism || '').split(/\n+/).map(s => s.trim()).filter(Boolean);
    addSection('Molecular & Biochemical Mechanism', mechanismParagraphs);
    addSection('Pharmacokinetics (ADME & Metabolism)', [ai.pharmacokineticsAdme]);
    addSection('Pharmacodynamics (Targets & Pathways)', [ai.pharmacodynamics]);

    if (Array.isArray(ai.molecularPathways) && ai.molecularPathways.length) {
        const section = document.createElement('div');
        section.className = 'ai-section';
        const heading = document.createElement('h4');
        heading.textContent = 'Receptors, Enzymes & Transporters';
        section.appendChild(heading);
        const list = document.createElement('div');
        list.className = 'ai-pathway-list';
        ai.molecularPathways.forEach((item) => {
            const card = document.createElement('div');
            card.className = 'ai-pathway-item';
            const title = document.createElement('strong');
            title.textContent = item.name;
            const role = document.createElement('span');
            role.className = 'ai-pathway-role';
            role.textContent = `(${item.role})`;
            const desc = document.createElement('p');
            desc.textContent = item.mechanism;
            card.append(title, role, desc);
            list.appendChild(card);
        });
        section.appendChild(list);
        aiBox.appendChild(section);
    }

    addSection('Established Evidence vs. Theoretical / Uncertain Mechanisms', [
        ai.evidenceDistinction,
        ai.researchContext,
        ai.evidenceAssessment
    ]);

    if (Array.isArray(ai.citedPapers) && ai.citedPapers.length) {
        const section = document.createElement('div');
        section.className = 'ai-section';
        const heading = document.createElement('h4');
        heading.textContent = 'Cited Peer-Reviewed References';
        section.appendChild(heading);
        const ul = document.createElement('ul');
        ul.className = 'ai-citations';
        ai.citedPapers.forEach((paper) => {
            const li = document.createElement('li');
            const refNum = document.createElement('strong');
            refNum.textContent = `[${paper.index}] `;
            const link = document.createElement('a');
            link.href = paper.doiUrl || paper.link;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = paper.title;
            const meta = document.createElement('div');
            meta.textContent = [
                (paper.authors || []).slice(0, 3).join(', '),
                paper.journal,
                paper.year ? `(${paper.year})` : null,
                paper.doi ? `DOI: ${paper.doi}` : null,
                paper.pmid ? `PMID: ${paper.pmid}` : null
            ].filter(Boolean).join(' · ');
            li.append(refNum, link, meta);
            ul.appendChild(li);
        });
        section.appendChild(ul);
        aiBox.appendChild(section);
    }

    const note = document.createElement('p');
    note.className = 'explanation-note';
    note.textContent = 'For academic research and educational use only — not clinical or prescribing advice.';
    aiBox.appendChild(note);
}

function renderResearchEvidence(research) {
    const evidenceList = document.getElementById('evidence-list');
    evidenceList.replaceChildren();
    const addMessage = (text, className = 'evidence-item') => {
        const item = document.createElement('div');
        item.className = className;
        item.textContent = text;
        evidenceList.appendChild(item);
    };

    if (!research || research.status !== 'ready') {
        addMessage('Research retrieval did not complete. No publications are being shown.');
        return;
    }
    if (research.cached) addMessage('Showing cached research for this medicine pair.', 'research-notice');
    (research.warnings || []).forEach(warning => addMessage(warning, 'research-warning'));
    if (!research.papers.length) {
        addMessage('No verified peer-reviewed research papers were found for this exact drug combination. This does not establish that the medicines are safe to combine.');
        return;
    }

    research.papers.forEach(paper => {
        const item = document.createElement('article');
        item.className = 'evidence-item research-paper';
        const title = document.createElement('a');
        title.href = paper.link;
        title.target = '_blank';
        title.rel = 'noopener noreferrer';
        title.textContent = paper.title;
        const metadata = document.createElement('p');
        metadata.className = 'research-metadata';
        metadata.textContent = `${paper.authors.join(', ') || 'Authors unavailable'}${paper.journal ? ` · ${paper.journal}` : ''}${paper.year ? ` (${paper.year})` : ''}`;
        const label = document.createElement('span');
        label.className = 'ev-badge research-coverage';
        label.textContent = paper.coverage === 'specific-drug-pair' ? 'Specific pair' : paper.coverage === 'single-drug' ? 'One medicine' : 'General mechanism';
        item.append(title, metadata, label);
        if (paper.pmid || paper.doi) {
            const identifiers = document.createElement('p');
            identifiers.className = 'research-identifiers';
            identifiers.textContent = [paper.pmid && `PMID: ${paper.pmid}`, paper.doi && `DOI: ${paper.doi}`].filter(Boolean).join(' · ');
            item.appendChild(identifiers);
        }
        const linksRow = document.createElement('div');
        linksRow.className = 'research-links';
        const pmcLink = document.createElement('a');
        pmcLink.href = paper.link;
        pmcLink.target = '_blank';
        pmcLink.rel = 'noopener noreferrer';
        pmcLink.textContent = 'Europe PMC ↗';
        linksRow.appendChild(pmcLink);
        if (paper.pmid) {
            const pubmedLink = document.createElement('a');
            pubmedLink.href = `https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(paper.pmid)}/`;
            pubmedLink.target = '_blank';
            pubmedLink.rel = 'noopener noreferrer';
            pubmedLink.textContent = 'PubMed ↗';
            linksRow.appendChild(pubmedLink);
        }
        if (paper.doi) {
            const doiLink = document.createElement('a');
            doiLink.href = `https://doi.org/${paper.doi}`;
            doiLink.target = '_blank';
            doiLink.rel = 'noopener noreferrer';
            doiLink.textContent = `DOI: ${paper.doi} ↗`;
            linksRow.appendChild(doiLink);
        }
        item.appendChild(linksRow);
        if (paper.abstract) {
            const details = document.createElement('details');
            const summary = document.createElement('summary');
            summary.textContent = 'Abstract';
            const abstract = document.createElement('p');
            abstract.textContent = paper.abstract;
            details.append(summary, abstract);
            item.appendChild(details);
        }
        evidenceList.appendChild(item);
    });
}

function generateAIExplanation() {
    const { drugA, drugB, sharedTargets, sharedPathways, enzymeInteractions } = currentAnalysis;
    const aiBox = document.getElementById('ai-text');
    
    aiBox.innerHTML = '<em><i class="fa-solid fa-spinner fa-spin"></i> Synthesizing biological explanation...</em>';
    
    setTimeout(() => {
        const english = [];
        const tamil = [];
        const activeEnzyme = enzymeInteractions.find(item => item.isInteraction);

        if (activeEnzyme) {
            english.push(`Both medicines use <strong>${activeEnzyme.enzyme}</strong>. One may change how quickly the body processes the other, which can change the amount of medicine in the body.`);
            tamil.push(`இரண்டு மருந்துகளும் <strong>${activeEnzyme.enzyme}</strong> என்ற என்சைமுடன் தொடர்புடையவை. ஒன்று மற்றொன்றை உடல் கையாளும் வேகத்தை மாற்றக்கூடும்; அதனால் உடலில் மருந்தின் அளவு மாறலாம்.`);
        } else if (enzymeInteractions.length > 0) {
            english.push(`Both medicines are connected to <strong>${enzymeInteractions[0].enzyme}</strong>. The demo data does not show a strong direct enzyme conflict.`);
            tamil.push(`இரண்டு மருந்துகளும் <strong>${enzymeInteractions[0].enzyme}</strong> என்ற என்சைமுடன் தொடர்புடையவை. இந்த மாதிரி தரவில் வலுவான நேரடி என்சைம் மோதல் காணப்படவில்லை.`);
        }
        if (sharedTargets.length > 0) {
            english.push(`They both act on <strong>${sharedTargets[0]}</strong>. Taking them together may increase effects linked to that target.`);
            tamil.push(`இரண்டும் <strong>${sharedTargets[0]}</strong> என்ற ஒரே உயிரியல் இலக்கில் செயல்படுகின்றன. சேர்த்து எடுத்தால் அந்த இலக்குடன் தொடர்புடைய விளைவு அதிகரிக்கலாம்.`);
        }
        if (sharedPathways.length > 0) {
            english.push(`They also affect the <strong>${sharedPathways[0]}</strong> body pathway.`);
            tamil.push(`இரண்டும் <strong>${sharedPathways[0]}</strong> என்ற உடல் செயல்முறையையும் பாதிக்கின்றன.`);
        }
        if (english.length === 0) {
            english.push('In this demo dataset, no main target, enzyme, or pathway is shared. This does not prove that the medicines are safe to combine.');
            tamil.push('இந்த மாதிரி தரவுத்தளத்தில் பொதுவான முக்கிய இலக்கு, என்சைம் அல்லது உடல் செயல்முறை கண்டறியப்படவில்லை. இதனால் இரண்டையும் சேர்த்து எடுத்துக் கொள்வது பாதுகாப்பானது என்று உறுதியாகாது.');
        }
        aiBox.innerHTML = `<div class="explanation-language"><strong>English (simple)</strong><p>${english.join(' ')}</p></div><div class="explanation-language"><strong>தமிழ் (எளிமையாக)</strong><p>${tamil.join(' ')}</p></div><p class="explanation-note">Demo information only — please ask a doctor or pharmacist before combining medicines.</p>`;
    }, 800);
}

// Cytoscape Network Graph
function renderNetwork(network) {
    const { drugA, drugB } = currentAnalysis;
    const elements = network ? [...network.nodes, ...network.edges] : [];

    // Fallback to local graph generation if the backend is unavailable.
    if (!network) {

    // Add Drug Nodes
    elements.push({ data: { id: drugA.id, name: drugA.name, type: 'drug' } });
    elements.push({ data: { id: drugB.id, name: drugB.name, type: 'drug' } });

    const processAttributes = (drug, type, key, edgeLabel) => {
        drug[key].forEach(attr => {
            const attrName = typeof attr === 'object' ? attr.name : attr;
            const attrRole = typeof attr === 'object' ? attr.role : edgeLabel;
            const nodeId = type + '_' + attrName.replace(/[^a-zA-Z0-9]/g, "");

            // Add node if not exists
            if (!elements.find(e => e.data.id === nodeId)) {
                elements.push({ data: { id: nodeId, name: attrName, type: type } });
            }
            
            // Add edge
            elements.push({ 
                data: { id: `${drug.id}_${nodeId}`, source: drug.id, target: nodeId, label: attrRole }
            });
        });
    };

    processAttributes(drugA, 'target', 'targets', 'targets');
    processAttributes(drugB, 'target', 'targets', 'targets');
    processAttributes(drugA, 'enzyme', 'enzymes', '');
    processAttributes(drugB, 'enzyme', 'enzymes', '');
    processAttributes(drugA, 'pathway', 'pathways', 'affects');
    processAttributes(drugB, 'pathway', 'pathways', 'affects');
    }

    if (cy) cy.destroy();

    cy = cytoscape({
        container: document.getElementById('cy'),
        elements: elements,
        style: [
            {
                selector: 'node',
                style: {
                    'label': 'data(name)',
                    'color': '#fff',
                    'text-valign': 'bottom',
                    'text-halign': 'center',
                    'text-margin-y': 5,
                    'font-size': '12px',
                    'font-family': 'Inter',
                    'text-outline-color': '#0a1128',
                    'text-outline-width': 2,
                }
            },
            {
                selector: 'node[type="drug"]',
                style: { 'background-color': '#00b4d8', 'width': 40, 'height': 40, 'shape': 'hexagon' }
            },
            {
                selector: 'node[type="target"]',
                style: { 'background-color': '#9d4edd', 'width': 30, 'height': 30 }
            },
            {
                selector: 'node[type="enzyme"]',
                style: { 'background-color': '#fb8500', 'width': 30, 'height': 30, 'shape': 'triangle' }
            },
            {
                selector: 'node[type="pathway"]',
                style: { 'background-color': '#2a9d8f', 'width': 35, 'height': 35, 'shape': 'diamond' }
            },
            {
                selector: 'edge',
                style: {
                    'width': 2,
                    'line-color': 'rgba(255,255,255,0.2)',
                    'target-arrow-color': 'rgba(255,255,255,0.2)',
                    'target-arrow-shape': 'triangle',
                    'curve-style': 'bezier',
                    'label': 'data(label)',
                    'font-size': '9px',
                    'color': '#adb5bd',
                    'text-rotation': 'autorotate',
                    'text-margin-y': -10
                }
            },
            {
                selector: '.dimmed',
                style: { 'opacity': 0.12, 'text-opacity': 0.12 }
            }
        ],
        layout: {
            name: 'cose', // Force-directed layout
            padding: 50,
            nodeRepulsion: 4000,
            idealEdgeLength: 100
        }
    });

    cy.on('tap', 'node', event => {
        const node = event.target;
        const label = node.data('name');
        const type = node.data('type');
        const links = node.connectedEdges().length;
        document.getElementById('network-selection').textContent = `${label} — ${type} node with ${links} connection${links === 1 ? '' : 's'}.`;
    });
}

function focusSharedNetwork() {
    if (!cy) return;
    const shared = cy.nodes().filter(node =>
        node.data('type') !== 'drug' &&
        node.connectedEdges().filter(edge => edge.target().id() === node.id()).length > 1
    );
    cy.elements().addClass('dimmed');
    cy.nodes('[type = "drug"]').removeClass('dimmed');
    shared.removeClass('dimmed');
    shared.connectedEdges().removeClass('dimmed');
    const focus = cy.nodes('[type = "drug"]').union(shared);
    cy.fit(focus, 60);
    document.getElementById('network-selection').textContent = shared.length ? `Showing ${shared.length} shared link${shared.length === 1 ? '' : 's'} connecting both medicines.` : 'No shared nodes were found for this pair in the demo data.';
}

function resetNetworkView() {
    if (!cy) return;
    cy.elements().removeClass('dimmed');
    cy.fit(cy.elements(), 50);
    document.getElementById('network-selection').textContent = 'Tip: shared nodes connect to both medicines.';
}

async function showHistory(event) {
    if (event) event.preventDefault();
    if (!currentUser) {
        showAuthForm('login');
        return;
    }
    showSection('history', event);
    await loadHistory();
}

async function loadHistory() {
    const statusEl = document.getElementById('history-status');
    const listEl = document.getElementById('history-list');
    statusEl.textContent = 'Loading your saved analyses...';
    listEl.replaceChildren();

    try {
        const response = await apiRequest('/history');
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error?.message || 'Unable to load history.');

        const items = payload.data || [];
        if (!items.length) {
            statusEl.textContent = 'No saved analyses yet. Run a drug-drug interaction analysis on the Dashboard to save it here.';
            return;
        }

        statusEl.textContent = `Showing ${items.length} saved ${items.length === 1 ? 'analysis' : 'analyses'}.`;
        items.forEach((item) => {
            const card = document.createElement('article');
            card.className = 'history-card glass-panel';

            const header = document.createElement('div');
            header.className = 'history-card-header';

            const title = document.createElement('div');
            title.className = 'history-card-title';
            title.textContent = `${item.drugAName} × ${item.drugBName}`;

            const badge = document.createElement('span');
            const badgeClass = item.riskLevel === 'high' ? 'badge-high' : item.riskLevel === 'moderate' ? 'badge-moderate' : 'badge-none';
            badge.className = `status-badge ${badgeClass}`;
            badge.textContent = item.riskLabel;

            header.append(title, badge);

            const meta = document.createElement('div');
            meta.className = 'history-card-meta';
            const dateStr = item.createdAt ? new Date(item.createdAt).toLocaleString() : '';
            meta.textContent = `${dateStr} · ${item.paperCount} research ${item.paperCount === 1 ? 'paper' : 'papers'} · AI: ${item.aiStatus}`;

            const summary = document.createElement('p');
            summary.className = 'history-card-summary';
            summary.textContent = item.aiSummary || 'Click "View Analysis" to inspect the biological network, mechanisms, and retrieved references.';

            const actions = document.createElement('div');
            actions.className = 'history-card-actions';

            const viewBtn = document.createElement('button');
            viewBtn.type = 'button';
            viewBtn.className = 'btn-primary small-btn';
            viewBtn.textContent = 'View Analysis';
            viewBtn.addEventListener('click', () => openHistoryItem(item.id));

            const deleteBtn = document.createElement('button');
            deleteBtn.type = 'button';
            deleteBtn.className = 'btn-danger-outline';
            deleteBtn.textContent = 'Delete';
            deleteBtn.addEventListener('click', () => deleteHistoryItem(item.id));

            actions.append(viewBtn, deleteBtn);
            card.append(header, meta, summary, actions);
            listEl.appendChild(card);
        });
    } catch (error) {
        statusEl.textContent = error.message || 'Could not load your analysis history.';
    }
}

async function openHistoryItem(id) {
    const statusEl = document.getElementById('history-status');
    try {
        const response = await apiRequest(`/history/${encodeURIComponent(id)}`);
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error?.message || 'Unable to load saved analysis.');
        const { data } = payload;
        currentAnalysis = normalizeApiAnalysis(data);
        currentHistoryId = data.historyId || id;
        showSection('results');
        updateUI();
        renderEasyExplanation(data.easyExplanation);
        renderResearchExplanation(data.researchExplanation || data.aiExplanation);
        renderResearchEvidence(data.research);
        renderNetwork(data.network);
    } catch (error) {
        statusEl.textContent = error.message || 'Could not open saved analysis.';
    }
}

async function deleteHistoryItem(id) {
    const statusEl = document.getElementById('history-status');
    try {
        const response = await apiRequest(`/history/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (!response.ok) {
            const payload = await response.json().catch(() => ({}));
            throw new Error(payload.error?.message || 'Unable to delete analysis.');
        }
        await loadHistory();
    } catch (error) {
        statusEl.textContent = error.message || 'Could not delete analysis.';
    }
}
