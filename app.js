
"use strict";

// ==========================================
// 1. INTERNAL API CONFIGURATION
// ==========================================

const API_ENDPOINT =
    "https://pik7uyv0x2.execute-api.ap-southeast-2.amazonaws.com/extract";

const MAX_FILE_SIZE = 3 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 2400;
const REQUEST_TIMEOUT = 180000;

const MIME_TYPES = {
    pdf: "application/pdf",
    png: "image/png",
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    svg: "image/svg+xml"
};


// ==========================================
// 2. APPLICATION STATE
// ==========================================

const $ = id => document.getElementById(id);

let selectedFile = null;
let preparedFile = null;
let extractionResult = null;
let confirmedDocument = null;
let previewURL = null;
let activeController = null;
let operationId = 0;


// ==========================================
// 3. SCREEN MANAGEMENT
// ==========================================

const SCREENS = [
    "uploadScreen",
    "processingScreen",
    "previewScreen",
    "reviewScreen",
    "successScreen",
    "errorScreen"
];

function showScreens(...visibleScreens) {

    for (const id of SCREENS) {
        $(id).hidden = !visibleScreens.includes(id);
    }

}

function showError(message) {

    $("errorMessage").textContent = message;

    $("retryButton").hidden = !preparedFile;

    showScreens("errorScreen");

}

function releasePreview() {

    if (previewURL) {
        URL.revokeObjectURL(previewURL);
        previewURL = null;
    }

    $("preview").replaceChildren();

}

function resetScanner() {

    operationId++;

    if (activeController) {
        activeController.abort();
        activeController = null;
    }

    selectedFile = null;
    preparedFile = null;
    extractionResult = null;
    confirmedDocument = null;

    releasePreview();

    $("fields").replaceChildren();
    $("tables").replaceChildren();
    $("warnings").replaceChildren();

    $("warnings").hidden = true;

    $("fileInput").value = "";
    $("cameraInput").value = "";

    showScreens("uploadScreen");

}


// ==========================================
// 4. CAMERA AND FILE UPLOAD
// ==========================================

$("scanButton").addEventListener("click", () => {

    $("cameraInput").click();

});

$("uploadButton").addEventListener("click", () => {

    $("fileInput").click();

});

for (const id of ["fileInput", "cameraInput"]) {

    $(id).addEventListener("change", event => {

        const file = event.target.files[0];

        event.target.value = "";

        if (file) {
            selectDocument(file);
        }

    });

}


// ==========================================
// 5. FILE VALIDATION
// ==========================================

function getExtension(filename) {

    return filename.includes(".")
        ? filename.split(".").pop().toLowerCase()
        : "";

}

async function validateFile(file) {

    const extension = getExtension(file.name);

    if (!Object.hasOwn(MIME_TYPES, extension)) {

        throw new Error(
            "Please choose a PDF, PNG, JPEG, JPG or SVG document."
        );

    }

    if (!file.size) {

        throw new Error(
            "The selected document is empty."
        );

    }

    if (file.size > MAX_FILE_SIZE) {

        throw new Error(
            "Please choose a document smaller than 3 MB."
        );

    }

    const bytes = new Uint8Array(
        await file.slice(0, 16).arrayBuffer()
    );

    // Validate PNG signature.

    if (extension === "png") {

        const signature = [
            137, 80, 78, 71, 13, 10, 26, 10
        ];

        if (!signature.every(
            (value, index) => bytes[index] === value
        )) {

            throw new Error("Invalid PNG document.");

        }

    }

    // Validate JPEG signature.

    if (extension === "jpeg" || extension === "jpg") {

        if (
            bytes[0] !== 255 ||
            bytes[1] !== 216 ||
            bytes[2] !== 255
        ) {

            throw new Error("Invalid JPEG document.");

        }

    }

    // Validate PDF signature.

    if (extension === "pdf") {

        const header = new TextDecoder().decode(
            bytes.slice(0, 5)
        );

        if (header !== "%PDF-") {

            throw new Error("Invalid PDF document.");

        }

    }

    return MIME_TYPES[extension];

}


// ==========================================
// 6. SVG VALIDATION
// ==========================================

async function readSVG(file) {

    const text = await file.text();

    const content = text.replace(
        /^\s*<\?xml[^?]*\?>/,
        ""
    );

    if (/<!DOCTYPE|<!ENTITY|<\?/i.test(content)) {

        throw new Error(
            "This SVG contains unsupported content."
        );

    }

    const doc = new DOMParser().parseFromString(
        text,
        "image/svg+xml"
    );

    const root = doc.documentElement;

    if (
        root.localName !== "svg" ||
        root.namespaceURI !==
            "http://www.w3.org/2000/svg" ||
        doc.querySelector("parsererror")
    ) {

        throw new Error("Invalid SVG document.");

    }

    const allowedTags = new Set([

        "svg",
        "g",
        "defs",
        "path",
        "rect",
        "circle",
        "ellipse",
        "line",
        "polyline",
        "polygon",
        "text",
        "tspan",
        "title",
        "desc",
        "linearGradient",
        "radialGradient",
        "stop",
        "clipPath",
        "mask",
        "pattern",
        "symbol",
        "use",
        "image"

    ]);

    const elements = [
        root,
        ...root.querySelectorAll("*")
    ];

    if (elements.length > 10000) {

        throw new Error(
            "The selected SVG is too complex."
        );

    }

    for (const element of elements) {

        if (
            element.namespaceURI !== root.namespaceURI ||
            !allowedTags.has(element.localName)
        ) {

            throw new Error(
                "SVG contains unsupported elements."
            );

        }

        for (const attribute of element.attributes) {

            const name =
                attribute.localName.toLowerCase();

            const value =
                attribute.value.trim();

            if (
                name.startsWith("on") ||
                name === "style" ||
                name === "base"
            ) {

                throw new Error(
                    "SVG contains unsupported active content."
                );

            }

            if (name === "href" || name === "src") {

                const localReference =
                    /^#[a-zA-Z0-9_.:-]+$/.test(value);

                const embeddedImage =
                    /^data:image\/(?:png|jpeg);base64,[a-zA-Z0-9+/=\s]+$/i
                        .test(value);

                if (!localReference && !embeddedImage) {

                    throw new Error(
                        "External SVG references are not supported."
                    );

                }

            }

            if (/url\s*\(/i.test(value)) {

                if (
                    !/^url\(\s*#[a-zA-Z0-9_.:-]+\s*\)$/i
                        .test(value)
                ) {

                    throw new Error(
                        "Unsupported SVG reference."
                    );

                }

            }

        }

    }

    return new XMLSerializer().serializeToString(root);

}


// ==========================================
// 7. LOAD IMAGE
// ==========================================

function loadImage(url) {

    return new Promise((resolve, reject) => {

        const image = new Image();

        image.onload = () => resolve(image);

        image.onerror = () => reject(
            new Error("Unable to read the image.")
        );

        image.src = url;

    });

}


// ==========================================
// 8. CONVERT SVG TO PNG INTERNALLY
// ==========================================

async function convertSVGToPNG(file) {

    const svg = await readSVG(file);

    const url = URL.createObjectURL(
        new Blob([svg], {
            type: "image/svg+xml"
        })
    );

    try {

        const image = await loadImage(url);

        const width = image.naturalWidth;
        const height = image.naturalHeight;

        if (!width || !height) {

            throw new Error(
                "Invalid SVG dimensions."
            );

        }

        const scale =
            MAX_IMAGE_DIMENSION /
            Math.max(width, height);

        const canvas =
            document.createElement("canvas");

        canvas.width = Math.max(
            1,
            Math.round(width * scale)
        );

        canvas.height = Math.max(
            1,
            Math.round(height * scale)
        );

        const ctx = canvas.getContext("2d");

        if (!ctx) {

            throw new Error(
                "Image conversion is unavailable."
            );

        }

        ctx.fillStyle = "#ffffff";

        ctx.fillRect(
            0,
            0,
            canvas.width,
            canvas.height
        );

        ctx.drawImage(
            image,
            0,
            0,
            canvas.width,
            canvas.height
        );

        const blob = await new Promise(
            (resolve, reject) => {

                canvas.toBlob(value => {

                    if (value) {

                        resolve(value);

                    } else {

                        reject(
                            new Error(
                                "Unable to convert SVG."
                            )
                        );

                    }

                }, "image/png");

            }
        );

        return new File(
            [blob],
            file.name.replace(/\.svg$/i, ".png"),
            {
                type: "image/png"
            }
        );

    } finally {

        URL.revokeObjectURL(url);

    }

}


// ==========================================
// 9. PREPARE DOCUMENT
// ==========================================

async function prepareDocument(file) {

    let mimeType = await validateFile(file);

    let processed = file;

    if (mimeType === "image/svg+xml") {

        processed = await convertSVGToPNG(file);

        mimeType = "image/png";

    }

    if (processed.size > MAX_FILE_SIZE) {

        throw new Error(
            "The processed document exceeds 3 MB."
        );

    }

    return {
        file: processed,
        mimeType: mimeType
    };

}


// ==========================================
// 10. AUTOMATIC DOCUMENT PROCESSING
// ==========================================

async function selectDocument(file) {

    resetScanner();

    const currentOperation = operationId;

    selectedFile = file;

    showScreens("processingScreen");

    $("processingMessage").textContent =
        "Preparing your document...";

    try {

        const prepared =
            await prepareDocument(file);

        if (currentOperation !== operationId) {
            return;
        }

        preparedFile = prepared;

        await extractDocument();

    } catch (error) {

        if (currentOperation !== operationId) {
            return;
        }

        showError(error.message);

    }

}


// ==========================================
// 11. BASE64 CONVERSION
// ==========================================

function toBase64(file) {

    return new Promise((resolve, reject) => {

        const reader = new FileReader();

        reader.onload = () => {

            resolve(
                String(reader.result).split(",")[1]
            );

        };

        reader.onerror = () => {

            reject(
                new Error(
                    "Unable to read the selected document."
                )
            );

        };

        reader.readAsDataURL(file);

    });

}


// ==========================================
// 12. INVOKE API GATEWAY
// ==========================================

async function extractDocument() {

    if (!preparedFile) return;

    const currentOperation = ++operationId;

    const currentFile = preparedFile;

    const controller = new AbortController();

    activeController = controller;

    showScreens("processingScreen");

    $("processingMessage").textContent =
        "Understanding and organizing your document...";

    const timeout = setTimeout(
        () => controller.abort(),
        REQUEST_TIMEOUT
    );

    try {

        const data = await toBase64(
            currentFile.file
        );

        if (currentOperation !== operationId) {
            return;
        }

        const response = await fetch(API_ENDPOINT, {

            method: "POST",

            headers: {
                "Content-Type": "application/json"
            },

            body: JSON.stringify({

                mimeType: currentFile.mimeType,

                data: data

            }),

            signal: controller.signal,

            cache: "no-store"

        });

        if (response.status === 504) {

            throw new Error(
                "Your document is taking longer than expected. " +
                "Please try a smaller or simpler document."
            );

        }

        let output;

        try {

            output = await response.json();

        } catch {

            throw new Error(
                "The scanner service returned an unexpected response."
            );

        }

        if (!response.ok || output.error) {

            throw new Error(

                typeof output.error === "string"
                    ? output.error
                    : "Unable to process your document."

            );

        }

        if (currentOperation !== operationId) {
            return;
        }

        validateResponse(output);

        extractionResult = output;

        renderPreview();

        renderReview();

        showScreens(
            "previewScreen",
            "reviewScreen"
        );

    } catch (error) {

        if (currentOperation !== operationId) {
            return;
        }

        if (error.name === "AbortError") {

            showError(
                "Processing took too long. Please try again."
            );

        } else if (error instanceof TypeError) {

            showError(
                "Unable to connect to the scanner service. " +
                "Please try again."
            );

        } else {

            showError(
                error.message ||
                "Unable to process your document."
            );

        }

    } finally {

        clearTimeout(timeout);

        if (activeController === controller) {

            activeController = null;

        }

    }

}


// ==========================================
// 13. VALIDATE BACKEND RESPONSE
// ==========================================

function validateResponse(data) {

    if (
        !data ||
        typeof data.documentName !== "string" ||
        typeof data.documentType !== "string" ||
        !Array.isArray(data.fields) ||
        !Array.isArray(data.tables)
    ) {

        throw new Error(
            "Invalid document extraction response."
        );

    }

    const keys = new Set();

    for (const field of data.fields) {

        if (
            !field ||
            typeof field.key !== "string" ||
            typeof field.label !== "string" ||
            typeof field.value !== "string" ||
            keys.has(field.key)
        ) {

            throw new Error(
                "Invalid extracted document field."
            );

        }

        keys.add(field.key);

    }

    for (const table of data.tables) {

        if (
            !table ||
            typeof table.title !== "string" ||
            !Array.isArray(table.columns) ||
            !Array.isArray(table.rows)
        ) {

            throw new Error(
                "Invalid extracted document table."
            );

        }

        if (!table.columns.every(
            value => typeof value === "string"
        )) {

            throw new Error(
                "Invalid document table headings."
            );

        }

        for (const row of table.rows) {

            if (
                !Array.isArray(row) ||
                row.length !== table.columns.length ||
                !row.every(
                    value => typeof value === "string"
                )
            ) {

                throw new Error(
                    "Invalid document table row."
                );

            }

        }

    }

    if (
        data.fields.length === 0 &&
        data.tables.length === 0
    ) {

        throw new Error(
            "No readable information was found. " +
            "Please try a clearer document."
        );

    }

}


// ==========================================
// 14. ORIGINAL DOCUMENT PREVIEW
// ==========================================

function renderPreview() {

    releasePreview();

    const blob = new Blob(
        [preparedFile.file],
        {
            type: preparedFile.mimeType
        }
    );

    previewURL = URL.createObjectURL(blob);

    let element;

    if (
        preparedFile.mimeType === "application/pdf"
    ) {

        element = document.createElement("iframe");

        element.title = "Original document";

        element.setAttribute("sandbox", "");

    } else {

        element = document.createElement("img");

        element.alt = "Original document";

    }

    element.src = previewURL;

    $("preview").appendChild(element);

    $("filename").textContent =
        selectedFile.name;

}


// ==========================================
// 15. DYNAMIC REVIEW SCREEN
// ==========================================

function renderReview() {

    $("documentName").textContent =
        extractionResult.documentName;

    const container = $("fields");

    container.replaceChildren();

    extractionResult.fields.forEach(
        (field, index) => {

            const wrapper =
                document.createElement("div");

            wrapper.className = "field";

            const label =
                document.createElement("label");

            label.textContent = field.label;

            label.htmlFor = `review-field-${index}`;

            const multiline =
                field.value.length > 100 ||
                field.value.includes("\n");

            const input = document.createElement(
                multiline ? "textarea" : "input"
            );

            input.id = label.htmlFor;

            if (!multiline) {

                input.type = "text";

            } else {

                input.rows = 3;

            }

            input.value = field.value;

            input.autocomplete = "off";

            input.spellcheck = false;

            input.addEventListener("input", () => {

                field.value = input.value;

            });

            wrapper.append(label, input);

            if (field.warning) {

                const warning =
                    document.createElement("p");

                warning.className = "field-warning";

                warning.textContent = field.warning;

                wrapper.appendChild(warning);

            }

            container.appendChild(wrapper);

        }
    );

    renderTables();

    renderWarnings();

}


// ==========================================
// 16. DYNAMIC EDITABLE TABLES
// ==========================================

function renderTables() {

    const container = $("tables");

    container.replaceChildren();

    extractionResult.tables.forEach(table => {

        const section =
            document.createElement("div");

        section.className = "table-section";

        const title =
            document.createElement("h3");

        title.textContent = table.title;

        const wrapper =
            document.createElement("div");

        wrapper.className = "table-wrapper";

        const element =
            document.createElement("table");

        const thead =
            document.createElement("thead");

        const headerRow =
            document.createElement("tr");

        table.columns.forEach(column => {

            const th =
                document.createElement("th");

            th.textContent = column;

            th.scope = "col";

            headerRow.appendChild(th);

        });

        thead.appendChild(headerRow);

        element.appendChild(thead);

        const tbody =
            document.createElement("tbody");

        table.rows.forEach((row, rowIndex) => {

            const tr =
                document.createElement("tr");

            row.forEach((value, columnIndex) => {

                const td =
                    document.createElement("td");

                const input =
                    document.createElement("textarea");

                input.value = value;

                input.rows = 2;

                input.spellcheck = false;

                input.setAttribute(
                    "aria-label",
                    `${table.columns[columnIndex]}, row ${rowIndex + 1}`
                );

                input.addEventListener("input", () => {

                    table.rows[rowIndex][columnIndex] =
                        input.value;

                });

                td.appendChild(input);

                tr.appendChild(td);

            });

            tbody.appendChild(tr);

        });

        element.appendChild(tbody);

        wrapper.appendChild(element);

        section.append(title, wrapper);

        container.appendChild(section);

    });

}


// ==========================================
// 17. DOCUMENT WARNINGS
// ==========================================

function renderWarnings() {

    const container = $("warnings");

    container.replaceChildren();

    const warnings = Array.isArray(
        extractionResult.warnings
    )
        ? extractionResult.warnings
        : [];

    container.hidden = warnings.length === 0;

    warnings.forEach(message => {

        const paragraph =
            document.createElement("p");

        paragraph.textContent = String(message);

        container.appendChild(paragraph);

    });

}


// ==========================================
// 18. INTERNAL JSON GENERATION
// ==========================================

function buildConfirmedDocument() {

    return {

        documentType:
            extractionResult.documentType,

        documentName:
            extractionResult.documentName,

        fields: Object.fromEntries(

            extractionResult.fields

                .filter(field => field.value.trim())

                .map(field => [

                    field.key,

                    field.value

                ])

        ),

        fieldDetails:

            extractionResult.fields

                .filter(field => field.value.trim())

                .map(field => ({

                    key: field.key,

                    label: field.label,

                    value: field.value,

                    sourceId: field.sourceId || null,

                    page: field.page || null

                })),

        tables: JSON.parse(
            JSON.stringify(extractionResult.tables)
        ),

        confirmedAt: new Date().toISOString()

    };

}


// ==========================================
// 19. USER CONFIRMATION
// ==========================================

$("confirmButton").addEventListener("click", () => {

    if (!extractionResult) return;

    const hasFields =
        extractionResult.fields.some(
            field => field.value.trim()
        );

    const hasTables =
        extractionResult.tables.some(
            table => table.rows.some(
                row => row.some(
                    value => value.trim()
                )
            )
        );

    if (!hasFields && !hasTables) {

        alert(
            "No document information is available to confirm."
        );

        return;

    }

    // Generate final JSON internally.
    // No download or export button.

    confirmedDocument = buildConfirmedDocument();

    // Future FamilyKit integration point.
    // Permanent storage will be implemented later.

    document.dispatchEvent(

        new CustomEvent(
            "familykit:documentConfirmed",
            {
                detail: structuredClone(
                    confirmedDocument
                )
            }
        )

    );

    releasePreview();

    selectedFile = null;
    preparedFile = null;
    extractionResult = null;

    $("fields").replaceChildren();
    $("tables").replaceChildren();
    $("warnings").replaceChildren();

    showScreens("successScreen");

});


// ==========================================
// 20. NAVIGATION
// ==========================================

$("cancelButton").addEventListener(
    "click",
    resetScanner
);

$("changeButton").addEventListener(
    "click",
    resetScanner
);

$("newScanButton").addEventListener(
    "click",
    resetScanner
);

$("chooseAnotherButton").addEventListener(
    "click",
    resetScanner
);

$("retryButton").addEventListener(
    "click",
    extractDocument
);


// ==========================================
// 21. CLEANUP
// ==========================================

window.addEventListener("pagehide", () => {

    resetScanner();

});


// ==========================================
// 22. INITIAL SCREEN
// ==========================================

showScreens("uploadScreen");