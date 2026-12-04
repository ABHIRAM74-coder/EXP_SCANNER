
"use strict";


// ==========================================
// CONFIGURATION
// ==========================================

const API_ENDPOINT =
    "PASTE_YOUR_API_GATEWAY_ENDPOINT_HERE";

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
// APPLICATION STATE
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
// SCREEN MANAGEMENT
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
// FILE SELECTION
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
// FILE VALIDATION
// ==========================================

function getExtension(filename) {

    return filename.split(".").pop().toLowerCase();

}


async function validateFile(file) {

    const extension = getExtension(file.name);

    if (!Object.hasOwn(MIME_TYPES, extension)) {

        throw new Error(

            "Please choose a PDF, PNG, JPEG, JPG or SVG file."

        );

    }

    if (!file.size) {

        throw new Error("The selected document is empty.");

    }

    if (file.size > MAX_FILE_SIZE) {

        throw new Error(

            "Please choose a document smaller than 3 MB."

        );

    }

    const bytes = new Uint8Array(

        await file.slice(0, 16).arrayBuffer()

    );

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

    if (extension === "jpeg" || extension === "jpg") {

        if (

            bytes[0] !== 255 ||

            bytes[1] !== 216 ||

            bytes[2] !== 255

        ) {

            throw new Error("Invalid JPEG document.");

        }

    }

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
// SAFE SVG VALIDATION
// ==========================================

async function readSVG(file) {

    const text = await file.text();

    const content = text.replace(

        /^\s*<\?xml[^?]*\?>/,

        ""

    );

    if (/<!DOCTYPE|<!ENTITY|<\?/i.test(content)) {

        throw new Error(

            "Unsupported SVG declarations."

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

        "svg", "g", "defs", "path",

        "rect", "circle", "ellipse",

        "line", "polyline", "polygon",

        "text", "tspan", "title", "desc",

        "linearGradient", "radialGradient",

        "stop", "clipPath", "mask",

        "pattern", "symbol", "use", "image"

    ]);

    const elements = [

        root,

        ...root.querySelectorAll("*")

    ];

    if (elements.length > 10000) {

        throw new Error("SVG is too complex.");

    }

    for (const element of elements) {

        if (

            element.namespaceURI !== root.namespaceURI ||

            !allowedTags.has(element.localName)

        ) {

            throw new Error(

                "SVG contains unsupported content."

            );

        }

        for (const attribute of element.attributes) {

            const name = attribute.localName.toLowerCase();

            const value = attribute.value.trim();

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

                        "External SVG references are not allowed."

                    );

                }

            }

            if (/url\s*\(/i.test(value)) {

                if (

                    !/^url\(\s*#[a-zA-Z0-9_.:-]+\s*\)$/i

                    .test(value)

                ) {

                    throw new Error(

                        "Unsupported SVG URL reference."

                    );

                }

            }

        }

    }

    return new XMLSerializer().serializeToString(root);

}


// ==========================================
// IMAGE LOADING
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
// SVG TO PNG CONVERSION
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

            throw new Error("Invalid SVG dimensions.");

        }

        const scale = MAX_IMAGE_DIMENSION /

            Math.max(width, height);

        const canvas = document.createElement("canvas");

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

            throw new Error("Image conversion unavailable.");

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

        const blob = await new Promise((resolve, reject) => {

            canvas.toBlob(value => {

                if (value) {

                    resolve(value);

                } else {

                    reject(

                        new Error("SVG conversion failed.")

                    );

                }

            }, "image/png");

        });

        return new File(

            [blob],

            file.name.replace(/\.svg$/i, ".png"),

            { type: "image/png" }

        );

    } finally {

        URL.revokeObjectURL(url);

    }

}


// ==========================================
// PREPARE DOCUMENT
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
// AUTOMATIC EXTRACTION ON SELECTION
// ==========================================

async function selectDocument(file) {

    resetScanner();

    const currentOperation = operationId;

    selectedFile = file;

    showScreens("processingScreen");

    $("processingMessage").textContent =

        "Preparing your document...";

    try {

        const prepared = await prepareDocument(file);

        if (currentOperation !== operationId) return;

        preparedFile = prepared;

        await extractDocument();

    } catch (error) {

        if (currentOperation !== operationId) return;

        showError(error.message);

    }

}


// ==========================================
// BASE64 ENCODING
// ==========================================

function toBase64(file) {

    return new Promise((resolve, reject) => {

        const reader = new FileReader();

        reader.onload = () => {

            resolve(

                String(reader.result).split(",")[1]

            );

        };

        reader.onerror = () => reject(

            new Error("Unable to read document.")

        );

        reader.readAsDataURL(file);

    });

}


// ==========================================
// API COMMUNICATION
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

        const endpoint = new URL(API_ENDPOINT);

        if (endpoint.protocol !== "https:") {

            throw new Error("Invalid scanner configuration.");

        }

        const data = await toBase64(currentFile.file);

        if (currentOperation !== operationId) return;

        const response = await fetch(endpoint, {

            method: "POST",

            headers: {

                "Content-Type": "application/json"

            },

            body: JSON.stringify({

                mimeType: currentFile.mimeType,

                data: data

            }),

            signal: controller.signal

        });

        const output = await response.json();

        if (!response.ok || output.error) {

            throw new Error(

                output.error ||

                "Unable to process the document."

            );

        }

        if (currentOperation !== operationId) return;

        validateResponse(output);

        extractionResult = output;

        renderPreview();

        renderReview();

        showScreens(

            "previewScreen",

            "reviewScreen"

        );

    } catch (error) {

        if (currentOperation !== operationId) return;

        if (error.name === "AbortError") {

            showError(

                "Processing took too long. Please try again."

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
// VALIDATE BACKEND RESPONSE
// ==========================================

function validateResponse(data) {

    if (

        !data ||

        typeof data.documentName !== "string" ||

        typeof data.documentType !== "string" ||

        !Array.isArray(data.fields) ||

        !Array.isArray(data.tables)

    ) {

        throw new Error("Invalid scanner response.");

    }

    const keys = new Set();

    for (const field of data.fields) {

        if (

            typeof field.key !== "string" ||

            typeof field.label !== "string" ||

            typeof field.value !== "string" ||

            keys.has(field.key)

        ) {

            throw new Error("Invalid document field.");

        }

        keys.add(field.key);

    }

    for (const table of data.tables) {

        if (

            typeof table.title !== "string" ||

            !Array.isArray(table.columns) ||

            !Array.isArray(table.rows)

        ) {

            throw new Error("Invalid document table.");

        }

        if (!table.columns.every(

            value => typeof value === "string"

        )) {

            throw new Error("Invalid table columns.");

        }

        for (const row of table.rows) {

            if (

                !Array.isArray(row) ||

                row.length !== table.columns.length ||

                !row.every(

                    value => typeof value === "string"

                )

            ) {

                throw new Error("Invalid table row.");

            }

        }

    }

}


// ==========================================
// ORIGINAL DOCUMENT PREVIEW
// ==========================================

function renderPreview() {

    releasePreview();

    const blob = new Blob(

        [preparedFile.file],

        { type: preparedFile.mimeType }

    );

    previewURL = URL.createObjectURL(blob);

    let element;

    if (preparedFile.mimeType === "application/pdf") {

        element = document.createElement("iframe");

        element.title = "Original document";

        element.setAttribute("sandbox", "");

    } else {

        element = document.createElement("img");

        element.alt = "Original document";

    }

    element.src = previewURL;

    $("preview").appendChild(element);

    $("filename").textContent = selectedFile.name;

}


// ==========================================
// DYNAMIC REVIEW FIELDS
// ==========================================

function renderReview() {

    $("documentName").textContent =

        extractionResult.documentName;

    const container = $("fields");

    container.replaceChildren();

    extractionResult.fields.forEach((field, index) => {

        if (!field.value.trim()) return;

        const wrapper = document.createElement("div");

        wrapper.className = "field";

        const label = document.createElement("label");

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

        }

        input.value = field.value;

        input.autocomplete = "off";

        input.spellcheck = false;

        input.addEventListener("input", () => {

            field.value = input.value;

        });

        wrapper.append(label, input);

        if (field.warning) {

            const warning = document.createElement("p");

            warning.className = "field-warning";

            warning.textContent = field.warning;

            wrapper.appendChild(warning);

        }

        container.appendChild(wrapper);

    });

    renderTables();

    renderWarnings();

}


// ==========================================
// DYNAMIC EDITABLE TABLES
// ==========================================

function renderTables() {

    const container = $("tables");

    container.replaceChildren();

    extractionResult.tables.forEach(table => {

        const section = document.createElement("div");

        section.className = "table-section";

        const title = document.createElement("h3");

        title.textContent = table.title;

        const wrapper = document.createElement("div");

        wrapper.className = "table-wrapper";

        const element = document.createElement("table");

        const thead = document.createElement("thead");

        const headerRow = document.createElement("tr");

        table.columns.forEach(column => {

            const th = document.createElement("th");

            th.textContent = column;

            headerRow.appendChild(th);

        });

        thead.appendChild(headerRow);

        element.appendChild(thead);

        const tbody = document.createElement("tbody");

        table.rows.forEach((row, rowIndex) => {

            const tr = document.createElement("tr");

            row.forEach((value, columnIndex) => {

                const td = document.createElement("td");

                const input = document.createElement(

                    "textarea"

                );

                input.value = value;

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
// DOCUMENT WARNINGS
// ==========================================

function renderWarnings() {

    const container = $("warnings");

    container.replaceChildren();

    const warnings = Array.isArray(

        extractionResult.warnings

    ) ? extractionResult.warnings : [];

    container.hidden = warnings.length === 0;

    warnings.forEach(message => {

        const paragraph = document.createElement("p");

        paragraph.textContent = String(message);

        container.appendChild(paragraph);

    });

}


// ==========================================
// GENERATE CONFIRMED JSON INTERNALLY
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

                    field.value.trim()

                ])

        ),

        fieldDetails:

            extractionResult.fields

                .filter(field => field.value.trim())

                .map(field => ({

                    key: field.key,

                    label: field.label,

                    value: field.value.trim()

                })),

        tables: JSON.parse(

            JSON.stringify(extractionResult.tables)

        ),

        confirmedAt: new Date().toISOString()

    };

}


// ==========================================
// CONFIRM DETAILS
// ==========================================

$("confirmButton").addEventListener("click", () => {

    if (!extractionResult) return;

    const hasFields = extractionResult.fields.some(

        field => field.value.trim()

    );

    const hasTables = extractionResult.tables.some(

        table => table.rows.some(

            row => row.some(value => value.trim())

        )

    );

    if (!hasFields && !hasTables) {

        alert(

            "No document information is available to confirm."

        );

        return;

    }

    // Generate final JSON internally.

    confirmedDocument = buildConfirmedDocument();

    // Future FamilyKit integration point:
    // await saveDocument(confirmedDocument);
    //
    // Permanent storage is not enabled.
    // Do not claim that the document was saved.

    document.dispatchEvent(

        new CustomEvent("familykit:documentConfirmed", {

            detail: structuredClone(confirmedDocument)

        })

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
// NAVIGATION EVENTS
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


window.addEventListener("pagehide", () => {

    if (activeController) {

        activeController.abort();

    }

    releasePreview();

});


// ==========================================
// INITIAL SCREEN
// ==========================================

showScreens("uploadScreen");
