// Mock Dataset for INTERACTX Prototype
// DISCLAIMER: Demo dataset — for prototype demonstration only. 

const database = [
    // --- PAIN & FEVER (NSAIDs / Analgesics) ---
    {
        id: "d1", name: "Paracetamol (Acetaminophen)", class: "Analgesic / Antipyretic",
        targets: ["COX-3 (central)", "TRPV1 receptor"],
        enzymes: [{ name: "CYP2E1", role: "Substrate (Metabolized by)" }, { name: "UGT1A1", role: "Substrate (Metabolized by)" }],
        pathways: ["Pain signaling", "Temperature regulation"]
    },
    {
        id: "d2", name: "Ibuprofen", class: "NSAID",
        targets: ["COX-1", "COX-2"],
        enzymes: [{ name: "CYP2C9", role: "Substrate (Metabolized by)" }],
        pathways: ["Prostaglandin synthesis", "Inflammatory response", "Arachidonic acid metabolism"]
    },
    {
        id: "d3", name: "Aspirin", class: "NSAID / Antiplatelet",
        targets: ["COX-1 (irreversible)", "COX-2"],
        enzymes: [{ name: "CYP2C9", role: "Substrate (Metabolized by)" }],
        pathways: ["Platelet aggregation", "Prostaglandin synthesis"]
    },
    {
        id: "d4", name: "Naproxen", class: "NSAID",
        targets: ["COX-1", "COX-2"],
        enzymes: [{ name: "CYP2C9", role: "Substrate (Metabolized by)" }],
        pathways: ["Prostaglandin synthesis", "Inflammatory response"]
    },
    {
        id: "d5", name: "Diclofenac", class: "NSAID",
        targets: ["COX-1", "COX-2"],
        enzymes: [{ name: "CYP2C9", role: "Substrate (Metabolized by)" }, { name: "CYP3A4", role: "Substrate (Metabolized by)" }],
        pathways: ["Prostaglandin synthesis", "Inflammatory response"]
    },

    // --- ANTACIDS & ACID REDUCERS ---
    {
        id: "d6", name: "Omeprazole", class: "Proton Pump Inhibitor (PPI)",
        targets: ["H+/K+ ATPase (Proton Pump)"],
        enzymes: [{ name: "CYP2C19", role: "Strong Inhibitor" }, { name: "CYP3A4", role: "Substrate (Metabolized by)" }],
        pathways: ["Gastric acid secretion"]
    },
    {
        id: "d7", name: "Pantoprazole", class: "Proton Pump Inhibitor (PPI)",
        targets: ["H+/K+ ATPase (Proton Pump)"],
        enzymes: [{ name: "CYP2C19", role: "Weak Inhibitor" }],
        pathways: ["Gastric acid secretion"]
    },
    {
        id: "d8", name: "Famotidine", class: "H2 Blocker",
        targets: ["Histamine H2 receptor"],
        enzymes: [],
        pathways: ["Gastric acid secretion", "Histamine signaling"]
    },
    {
        id: "d9", name: "Calcium Carbonate (Tums)", class: "Antacid",
        targets: ["Gastric acid (Neutralization)"],
        enzymes: [],
        pathways: ["pH regulation", "Calcium metabolism"]
    },

    // --- ALLERGY & COLD ---
    {
        id: "d10", name: "Cetirizine (Zyrtec)", class: "Antihistamine",
        targets: ["Histamine H1 receptor"],
        enzymes: [],
        pathways: ["Histamine signaling", "Allergic response"]
    },
    {
        id: "d11", name: "Loratadine (Claritin)", class: "Antihistamine",
        targets: ["Histamine H1 receptor"],
        enzymes: [{ name: "CYP3A4", role: "Substrate (Metabolized by)" }, { name: "CYP2D6", role: "Substrate (Metabolized by)" }],
        pathways: ["Histamine signaling", "Allergic response"]
    },
    {
        id: "d12", name: "Diphenhydramine (Benadryl)", class: "Antihistamine (First Gen)",
        targets: ["Histamine H1 receptor", "Muscarinic acetylcholine receptor"],
        enzymes: [{ name: "CYP2D6", role: "Inhibitor" }],
        pathways: ["Histamine signaling", "CNS depression"]
    },
    {
        id: "d13", name: "Dextromethorphan", class: "Cough Suppressant",
        targets: ["NMDA receptor", "Sigma-1 receptor"],
        enzymes: [{ name: "CYP2D6", role: "Substrate (Metabolized by)" }],
        pathways: ["Cough reflex arc"]
    },

    // --- CARDIOVASCULAR, BP, & CHOLESTEROL ---
    {
        id: "d14", name: "Atorvastatin", class: "Statin",
        targets: ["HMG-CoA reductase"],
        enzymes: [{ name: "CYP3A4", role: "Substrate (Metabolized by)" }],
        pathways: ["Cholesterol biosynthesis", "Lipid metabolism"]
    },
    {
        id: "d15", name: "Rosuvastatin", class: "Statin",
        targets: ["HMG-CoA reductase"],
        enzymes: [{ name: "CYP2C9", role: "Substrate (Metabolized by - Minor)" }],
        pathways: ["Cholesterol biosynthesis", "Lipid metabolism"]
    },
    {
        id: "d16", name: "Amlodipine", class: "Calcium Channel Blocker",
        targets: ["L-type calcium channel"],
        enzymes: [{ name: "CYP3A4", role: "Substrate (Metabolized by)" }],
        pathways: ["Vascular smooth muscle relaxation", "Blood pressure regulation"]
    },
    {
        id: "d17", name: "Lisinopril", class: "ACE Inhibitor",
        targets: ["Angiotensin-converting enzyme (ACE)"],
        enzymes: [],
        pathways: ["Renin-angiotensin-aldosterone system (RAAS)", "Blood pressure regulation"]
    },
    {
        id: "d18", name: "Losartan", class: "ARB",
        targets: ["Angiotensin II receptor type 1 (AT1)"],
        enzymes: [{ name: "CYP2C9", role: "Substrate (Metabolized by)" }, { name: "CYP3A4", role: "Substrate (Metabolized by)" }],
        pathways: ["Renin-angiotensin-aldosterone system (RAAS)", "Blood pressure regulation"]
    },
    {
        id: "d19", name: "Metoprolol", class: "Beta-blocker",
        targets: ["Beta-1 adrenergic receptor"],
        enzymes: [{ name: "CYP2D6", role: "Substrate (Metabolized by)" }],
        pathways: ["Adrenergic signaling", "Cardiac muscle regulation"]
    },
    {
        id: "d20", name: "Clopidogrel", class: "Antiplatelet",
        targets: ["P2Y12 receptor"],
        enzymes: [{ name: "CYP2C19", role: "Requires activation by (Prodrug)" }],
        pathways: ["Platelet aggregation", "Hemostasis"]
    },

    // --- METABOLIC & ENDOCRINE ---
    {
        id: "d21", name: "Metformin", class: "Antidiabetic",
        targets: ["AMP-activated protein kinase (AMPK)"],
        enzymes: [],
        pathways: ["Hepatic gluconeogenesis inhibition", "Glucose metabolism"]
    },
    {
        id: "d22", name: "Levothyroxine", class: "Thyroid Hormone",
        targets: ["Thyroid hormone receptor"],
        enzymes: [],
        pathways: ["Metabolic rate regulation", "Endocrine signaling"]
    },

    // --- ANTIBIOTICS ---
    {
        id: "d23", name: "Amoxicillin", class: "Penicillin Antibiotic",
        targets: ["Penicillin-binding proteins (PBPs)"],
        enzymes: [],
        pathways: ["Bacterial cell wall synthesis"]
    },
    {
        id: "d24", name: "Azithromycin", class: "Macrolide Antibiotic",
        targets: ["50S ribosomal subunit"],
        enzymes: [{ name: "CYP3A4", role: "Weak Inhibitor" }],
        pathways: ["Bacterial protein synthesis"]
    },
    {
        id: "d25", name: "Ciprofloxacin", class: "Fluoroquinolone",
        targets: ["DNA gyrase", "Topoisomerase IV"],
        enzymes: [{ name: "CYP1A2", role: "Strong Inhibitor" }],
        pathways: ["Bacterial DNA replication"]
    },

    // --- CNS, MOOD & SLEEP ---
    {
        id: "d26", name: "Escitalopram (Lexapro)", class: "SSRI",
        targets: ["SERT (Serotonin transporter)"],
        enzymes: [{ name: "CYP2C19", role: "Substrate (Metabolized by)" }, { name: "CYP3A4", role: "Substrate (Metabolized by)" }],
        pathways: ["Serotonergic synapse signaling", "Mood regulation"]
    },
    {
        id: "d27", name: "Sertraline (Zoloft)", class: "SSRI",
        targets: ["SERT (Serotonin transporter)"],
        enzymes: [{ name: "CYP2C19", role: "Inhibitor" }, { name: "CYP2D6", role: "Weak Inhibitor" }],
        pathways: ["Serotonergic synapse signaling", "Mood regulation"]
    },
    {
        id: "d28", name: "Melatonin", class: "Sleep Aid / Hormone",
        targets: ["MT1 receptor", "MT2 receptor"],
        enzymes: [{ name: "CYP1A2", role: "Substrate (Metabolized by)" }],
        pathways: ["Circadian rhythm regulation"]
    },

    // --- COMMON DIETARY / VITAMINS ---
    {
        id: "d29", name: "Caffeine", class: "Stimulant",
        targets: ["Adenosine receptors (A1, A2A)"],
        enzymes: [{ name: "CYP1A2", role: "Substrate (Metabolized by)" }],
        pathways: ["CNS stimulation", "Metabolic rate regulation"]
    },
    {
        id: "d30", name: "Vitamin D3 (Cholecalciferol)", class: "Vitamin",
        targets: ["Vitamin D receptor (VDR)"],
        enzymes: [{ name: "CYP27B1", role: "Requires activation by" }],
        pathways: ["Calcium metabolism", "Bone mineralization"]
    }
];
