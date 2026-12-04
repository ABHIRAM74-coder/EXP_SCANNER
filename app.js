
// ==========================================
// FAMILYKIT AI DOCUMENT SCANNER
// ==========================================

const $ = id => document.getElementById(id);

let selectedFile = null;
let previewURL = null;
let extractionResult = null;
let isExtracting = false;

const MAX_FILE_SIZE = 3 * 1024 * 1024;

const ALLOWED_TYPES = [
    "image/jpeg",
    "image/png",
    "image/webp",
    "application/pdf"
];

const DOCUMENT_NAMES = {
    aadhaar: "Aadhaar Card",
    pan: "PAN Card",
    driving_licence: "Driving Licence",
    passport: "Passport"
};


// ==========================================
// STATUS MESSAGE
// ==========================================

function showStatus(message, type = "") {

    $("status").textContent = message;
    $("status").className = type;

}


// ==========================================
// DOCUMENT SELECTION
// ==========================================

$("file").addEventListener("change", event => {

    selectDocument(event.target.files[0]);

});

$("camera").addEventListener("change", event => {

    selectDocument(event.target.files[0]);

});


function selectDocument(file) {

    if (!file || isExtracting) return;

    selectedFile = null;
    extractionResult = null;

    $("results").hidden = true;
    $("preview").replaceChildren();
    $("filename").textContent = "No document selected";

    if (previewURL) {

        URL.revokeObjectURL(previewURL);
        previewURL = null;

    }

    if (!ALLOWED_TYPES.includes(file.type)) {

        showStatus(
            "Please select a JPEG, PNG, WebP or PDF file.",
            "error"
        );

        return;
    }

    if (file.size === 0 || file.size > MAX_FILE_SIZE) {

        showStatus(
            "Document must be between 1 byte and 3 MB.",
            "error"
        );

        return;
    }

    selectedFile = file;

    $("filename").textContent =
        file.name + " (" +
        (file.size / 1024).toFixed(1) + " KB)";

    displayPreview(file);

    showStatus("Document ready for extraction.", "success");

}


// ==========================================
// DOCUMENT PREVIEW
// ==========================================

function displayPreview(file) {

    previewURL = URL.createObjectURL(file);

    let previewElement;

    if (file.type === "application/pdf") {

        previewElement = document.createElement("iframe");
        previewElement.title = "PDF document preview";

    } else {

        previewElement = document.createElement("img");
        previewElement.alt = "Original document";

    }

    previewElement.src = previewURL;

    $("preview").replaceChildren(previewElement);

}


// ==========================================
// CONVERT DOCUMENT TO BASE64
// ==========================================

function convertToBase64(file) {

    return new Promise((resolve, reject) => {

        const reader = new FileReader();

        reader.onload = () => {

            const base64 = reader.result.split(",")[1];

            resolve(base64);

        };

        reader.onerror = () => {

            reject(new Error("Unable to read document."));

        };

        reader.readAsDataURL(file);

    });

}


// ==========================================
// LOADING STATE
// ==========================================

function setLoading(loading) {

    isExtracting = loading;

    $("loader").hidden = !loading;
    $("extract").disabled = loading;
    $("file").disabled = loading;
    $("camera").disabled = loading;
    $("type").disabled = loading;
    $("endpoint").disabled = loading;

    $("extract").textContent = loading
        ? "Extracting..."
        : "Extract Details";

}


// ==========================================
// CALL AWS LAMBDA THROUGH API GATEWAY
// ==========================================

$("extract").addEventListener("click", extractDocument);


async function extractDocument() {

    if (isExtracting) return;

    if (!selectedFile) {

        showStatus("Please select a document first.", "error");
        return;

    }

    const endpoint = $("endpoint").value.trim();

    try {

        const url = new URL(endpoint);

        if (url.protocol !== "https:") {

            throw new Error("HTTPS required");

        }

    } catch {

        showStatus(
            "Enter a valid HTTPS API Gateway endpoint.",
            "error"
        );

        return;
    }

    setLoading(true);

    $("results").hidden = true;
    extractionResult = null;

    showStatus("Sending document to AWS...");

    const controller = new AbortController();

    const timeout = setTimeout(
        () => controller.abort(),
        120000
    );

    try {

        const base64Data =
            await convertToBase64(selectedFile);

        const requestBody = {

            documentType: $("type").value,

            mimeType: selectedFile.type,

            data: base64Data

        };

        const response = await fetch(endpoint, {

            method: "POST",

            headers: {
                "Content-Type": "application/json"
            },

            body: JSON.stringify(requestBody),

            signal: controller.signal

        });

        const responseText = await response.text();

        let data;

        try {

            data = JSON.parse(responseText);

        } catch {

            throw new Error(
                "AWS returned an invalid JSON response."
            );

        }

        if (!response.ok) {

            throw new Error(
                data.error ||
                data.message ||
                "AWS request failed: " + response.status
            );

        }

        // Handle wrapped Lambda responses if necessary.

        if (typeof data.body === "string") {

            data = JSON.parse(data.body);

        }

        if (data.error) {

            throw new Error(data.error);

        }

        if (!Array.isArray(data.fields)) {

            throw new Error(
                "Response does not contain valid extracted fields."
            );

        }

        const validFields = data.fields.every(field =>

            field &&
            typeof field.key === "string" &&
            typeof field.label === "string" &&
            typeof field.value === "string"

        );

        if (!validFields) {

            throw new Error(
                "Invalid field structure returned by Lambda."
            );

        }

        extractionResult = data;

        renderExtractedFields();

        showStatus(
            "Extraction complete. Please verify all values.",
            "success"
        );

    } catch (error) {

        if (error.name === "AbortError") {

            showStatus("Extraction request timed out.", "error");

        } else {

            showStatus(
                "Extraction failed: " + error.message,
                "error"
            );

        }

    } finally {

        clearTimeout(timeout);
        setLoading(false);

    }

}


// ==========================================
// RENDER DYNAMIC REVIEW DETAILS
// ==========================================

function renderExtractedFields() {

    const container = $("fields");

    container.replaceChildren();

    const documentType = extractionResult.documentType;

    $("detectedType").textContent =
        "Detected Document: " +
        (DOCUMENT_NAMES[documentType] || documentType);

    extractionResult.fields.forEach((field, index) => {

        // Hide absent optional fields.

        if (!field.required && !field.value.trim()) {

            return;

        }

        const wrapper = document.createElement("div");

        wrapper.className = "field";

        // Use the printed label returned by Lambda.

        const label = document.createElement("label");

        label.htmlFor = "field-" + index;

        label.textContent = field.label;

        if (field.required) {

            const required = document.createElement("span");

            required.className = "required";
            required.textContent = " *";

            label.appendChild(required);

        }

        // Editable extracted value.

        const input = document.createElement("input");

        input.id = "field-" + index;
        input.type = "text";
        input.value = field.value || "";
        input.required = Boolean(field.required);

        input.addEventListener("input", () => {

            field.value = input.value;

            updateMappedJSON();

        });

        wrapper.appendChild(label);
        wrapper.appendChild(input);

        // Stable FamilyKit internal key.

        const internalKey = document.createElement("small");

        internalKey.className = "field-key";

        internalKey.textContent =
            "Internal key: " + field.key;

        wrapper.appendChild(internalKey);

        // Display validation or uncertainty warning.

        if (field.warning) {

            input.classList.add("warning-input");

            const warning = document.createElement("small");

            warning.className = "warning";

            warning.textContent = "⚠ " + field.warning;

            wrapper.appendChild(warning);

        }

        container.appendChild(wrapper);

    });

    $("raw").textContent = JSON.stringify(
        extractionResult.raw || {},
        null,
        2
    );

    $("diagnostics").textContent = JSON.stringify(
        extractionResult.diagnostics || {},
        null,
        2
    );

    updateMappedJSON();

    $("results").hidden = false;

    $("results").scrollIntoView({
        behavior: "smooth"
    });

}


// ==========================================
// GENERATE MAPPED FAMILYKIT JSON
// ==========================================

function getMappedData() {

    if (!extractionResult) return null;

    const fields = Object.fromEntries(

        extractionResult.fields

            .filter(field => field.value.trim())

            .map(field => [

                field.key,

                field.value.trim()

            ])

    );

    return {

        documentType: extractionResult.documentType,

        fields: fields

    };

}


function updateMappedJSON() {

    $("mapped").textContent = JSON.stringify(

        getMappedData(),

        null,

        2

    );

}


// ==========================================
// CONFIRM AND EXPORT JSON
// ==========================================

$("confirm").addEventListener("click", () => {

    if (!extractionResult) return;

    const missingFields = extractionResult.fields.filter(

        field => field.required && !field.value.trim()

    );

    if (missingFields.length > 0) {

        alert(

            "Please complete required fields:\n" +

            missingFields.map(field => field.label).join("\n")

        );

        return;

    }

    const verified = window.confirm(

        "Have you verified all extracted values " +

        "against the original document?"

    );

    if (!verified) return;

    const finalData = getMappedData();

    const blob = new Blob(

        [JSON.stringify(finalData, null, 2)],

        { type: "application/json" }

    );

    const downloadURL = URL.createObjectURL(blob);

    const link = document.createElement("a");

    link.href = downloadURL;

    link.download =
        extractionResult.documentType + "-confirmed.json";

    document.body.appendChild(link);

    link.click();

    link.remove();

    setTimeout(() => {

        URL.revokeObjectURL(downloadURL);

    }, 1000);

    alert("Confirmed JSON exported successfully.");

});


// Release document preview when leaving the page.

window.addEventListener("beforeunload", () => {

    if (previewURL) {

        URL.revokeObjectURL(previewURL);

    }

});
