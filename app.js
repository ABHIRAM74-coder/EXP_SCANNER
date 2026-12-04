
// ==================================================
// FAMILYKIT AI DOCUMENT SCANNER
// Supported formats: PDF, PNG, JPEG, JPG, SVG
// Backend: AWS Lambda + Amazon Nova 2 Lite
// ==================================================


// ==================================================
// 1. GLOBAL VARIABLES AND CONFIGURATION
// ==================================================

const $ = id => document.getElementById(id);

let selectedFile = null;
let previewURL = null;
let extractionResult = null;
let isExtracting = false;

const MAX_FILE_SIZE = 3 * 1024 * 1024;

const MAX_IMAGE_DIMENSION = 2400;

const ALLOWED_EXTENSIONS = [
    "pdf",
    "png",
    "jpeg",
    "jpg",
    "svg"
];

const MIME_TYPES = {
    pdf: "application/pdf",
    png: "image/png",
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    svg: "image/svg+xml"
};

const DOCUMENT_NAMES = {
    aadhaar: "Aadhaar Card",
    pan: "PAN Card",
    driving_licence: "Driving Licence",
    passport: "Passport",
    unknown: "Unknown Document"
};


// ==================================================
// 2. STATUS MESSAGES
// ==================================================

function showStatus(message, type = "") {

    $("status").textContent = message;
    $("status").className = type;

}


// ==================================================
// 3. FILE EXTENSION AND MIME TYPE
// ==================================================

function getFileExtension(filename) {

    return filename
        .split(".")
        .pop()
        .toLowerCase();

}


function getMimeType(file) {

    const extension = getFileExtension(file.name);

    return MIME_TYPES[extension] || "";

}


// ==================================================
// 4. VALIDATE FILE CONTENT
// ==================================================

async function validateFile(file) {

    const extension = getFileExtension(file.name);

    if (!ALLOWED_EXTENSIONS.includes(extension)) {

        throw new Error(
            "Only PDF, PNG, JPEG, JPG and SVG files are supported."
        );

    }

    if (file.size === 0) {

        throw new Error("The selected file is empty.");

    }

    if (file.size > MAX_FILE_SIZE) {

        throw new Error(
            "Maximum supported file size is 3 MB."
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

        const valid = signature.every(
            (value, index) => bytes[index] === value
        );

        if (!valid) {

            throw new Error("Invalid PNG file.");

        }

    }

    // Validate JPEG / JPG signature.

    if (extension === "jpeg" || extension === "jpg") {

        if (
            bytes[0] !== 0xFF ||
            bytes[1] !== 0xD8 ||
            bytes[2] !== 0xFF
        ) {

            throw new Error("Invalid JPEG file.");

        }

    }

    // Validate PDF signature.

    if (extension === "pdf") {

        const header = new TextDecoder().decode(
            bytes.slice(0, 5)
        );

        if (header !== "%PDF-") {

            throw new Error("Invalid PDF file.");

        }

    }

    // Validate SVG structure and safety.

    if (extension === "svg") {

        await readSafeSVG(file);

    }

    return true;

}


// ==================================================
// 5. SAFE SVG VALIDATION
// ==================================================

async function readSafeSVG(file) {

    const svgText = await file.text();

    // Reject XML entity declarations and DOCTYPE.

    if (/<!DOCTYPE|<!ENTITY/i.test(svgText)) {

        throw new Error(
            "SVG contains unsupported XML declarations."
        );

    }

    const parser = new DOMParser();

    const documentSVG = parser.parseFromString(
        svgText,
        "image/svg+xml"
    );

    if (documentSVG.querySelector("parsererror")) {

        throw new Error("Invalid SVG document.");

    }

    const root = documentSVG.documentElement;

    if (
        root.localName !== "svg" ||
        root.namespaceURI !== "http://www.w3.org/2000/svg"
    ) {

        throw new Error("Invalid SVG root element.");

    }

    // Conservative allowlist for static SVG graphics.

    const allowedElements = new Set([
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

    for (const element of elements) {

        if (
            element.namespaceURI !==
                "http://www.w3.org/2000/svg" ||
            !allowedElements.has(element.localName)
        ) {

            throw new Error(
                "SVG contains unsupported or active content."
            );

        }

        for (const attribute of [...element.attributes]) {

            const name = attribute.localName.toLowerCase();

            const value = attribute.value.trim();

            // Reject event handlers.

            if (name.startsWith("on")) {

                throw new Error(
                    "SVG contains unsafe event handlers."
                );

            }

            // Reject embedded CSS and XML base URLs.

            if (name === "style" || name === "base") {

                throw new Error(
                    "SVG contains unsupported styling or references."
                );

            }

            // Allow only local references or embedded raster images.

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

            // Allow local SVG gradients, masks and clipping references.

            if (/url\s*\(/i.test(value)) {

                const localURL =
                    /^url\(\s*#[a-zA-Z0-9_.:-]+\s*\)$/i
                    .test(value);

                if (!localURL) {

                    throw new Error(
                        "SVG contains an unsupported URL reference."
                    );

                }

            }

        }

    }

    return new XMLSerializer().serializeToString(root);

}


// ==================================================
// 6. FILE SELECTION EVENTS
// ==================================================

$("file").addEventListener("change", event => {

    selectDocument(event.target.files[0]);

    event.target.value = "";

});


$("camera").addEventListener("change", event => {

    selectDocument(event.target.files[0]);

    event.target.value = "";

});


// ==================================================
// 7. SELECT AND VALIDATE DOCUMENT
// ==================================================

async function selectDocument(file) {

    if (!file || isExtracting) return;

    selectedFile = null;
    extractionResult = null;

    $("results").hidden = true;

    $("preview").replaceChildren();

    $("fields").replaceChildren();

    $("filename").textContent = "No document selected";

    $("raw").textContent = "";
    $("mapped").textContent = "";
    $("diagnostics").textContent = "";

    releasePreview();

    $("extract").disabled = true;
    $("file").disabled = true;
    $("camera").disabled = true;

    try {

        showStatus("Validating document...");

        await validateFile(file);

        selectedFile = file;

        $("filename").textContent =
            file.name +
            " (" +
            (file.size / 1024).toFixed(1) +
            " KB)";

        await displayPreview(file);

        showStatus(
            "Document ready for extraction.",
            "success"
        );

    } catch (error) {

        selectedFile = null;

        showStatus(error.message, "error");

    } finally {

        $("extract").disabled = false;
        $("file").disabled = false;
        $("camera").disabled = false;

    }

}


// ==================================================
// 8. RELEASE PREVIOUS PREVIEW
// ==================================================

function releasePreview() {

    if (previewURL) {

        URL.revokeObjectURL(previewURL);

        previewURL = null;

    }

}


// ==================================================
// 9. DISPLAY DOCUMENT PREVIEW
// ==================================================

async function displayPreview(file) {

    releasePreview();

    const mimeType = getMimeType(file);

    let previewFile = file;

    if (mimeType === "image/svg+xml") {

        // Display a rasterized preview instead of
        // inserting untrusted SVG into the page.

        previewFile = await convertSVGToPNG(file);

    }

    previewURL = URL.createObjectURL(previewFile);

    let previewElement;

    if (mimeType === "application/pdf") {

        previewElement = document.createElement("iframe");

        previewElement.title = "PDF document preview";

    } else {

        previewElement = document.createElement("img");

        previewElement.alt = "Original document preview";

    }

    previewElement.src = previewURL;

    $("preview").replaceChildren(previewElement);

}


// ==================================================
// 10. LOAD IMAGE
// ==================================================

function loadImage(url) {

    return new Promise((resolve, reject) => {

        const image = new Image();

        image.onload = () => resolve(image);

        image.onerror = () => {

            reject(
                new Error("Unable to render the image.")
            );

        };

        image.src = url;

    });

}


// ==================================================
// 11. CONVERT SVG TO PNG
// ==================================================

async function convertSVGToPNG(file) {

    const safeSVG = await readSafeSVG(file);

    const svgBlob = new Blob(
        [safeSVG],
        { type: "image/svg+xml" }
    );

    const svgURL = URL.createObjectURL(svgBlob);

    try {

        const image = await loadImage(svgURL);

        const originalWidth =
            image.naturalWidth || image.width;

        const originalHeight =
            image.naturalHeight || image.height;

        if (!originalWidth || !originalHeight) {

            throw new Error(
                "SVG image dimensions are invalid."
            );

        }

        // Rasterize at a readable resolution.

        const scale =
            MAX_IMAGE_DIMENSION /
            Math.max(originalWidth, originalHeight);

        const width = Math.max(
            1,
            Math.round(originalWidth * scale)
        );

        const height = Math.max(
            1,
            Math.round(originalHeight * scale)
        );

        const canvas = document.createElement("canvas");

        canvas.width = width;
        canvas.height = height;

        const context = canvas.getContext("2d");

        if (!context) {

            throw new Error(
                "Canvas is not supported by this browser."
            );

        }

        // Use white background for transparent SVGs.

        context.fillStyle = "#ffffff";

        context.fillRect(
            0,
            0,
            width,
            height
        );

        context.drawImage(
            image,
            0,
            0,
            width,
            height
        );

        const pngBlob = await new Promise(
            (resolve, reject) => {

                canvas.toBlob(blob => {

                    if (!blob) {

                        reject(
                            new Error(
                                "SVG conversion failed."
                            )
                        );

                        return;

                    }

                    resolve(blob);

                }, "image/png");

            }
        );

        const filename = file.name.replace(
            /\.svg$/i,
            ".png"
        );

        return new File(
            [pngBlob],
            filename,
            { type: "image/png" }
        );

    } finally {

        URL.revokeObjectURL(svgURL);

    }

}


// ==================================================
// 12. PREPARE DOCUMENT FOR AWS BEDROCK
// ==================================================

async function prepareDocument(file) {

    const mimeType = getMimeType(file);

    let preparedFile = file;

    let preparedMimeType = mimeType;

    let converted = false;

    if (mimeType === "image/svg+xml") {

        showStatus("Converting SVG to PNG...");

        preparedFile = await convertSVGToPNG(file);

        preparedMimeType = "image/png";

        converted = true;

    }

    // Check size again after conversion.

    if (preparedFile.size > MAX_FILE_SIZE) {

        throw new Error(
            "The processed document exceeds 3 MB. " +
            "Please upload a smaller document."
        );

    }

    return {

        file: preparedFile,

        mimeType: preparedMimeType,

        originalFormat: mimeType,

        converted: converted

    };

}


// ==================================================
// 13. CONVERT FILE TO BASE64
// ==================================================

function convertToBase64(file) {

    return new Promise((resolve, reject) => {

        const reader = new FileReader();

        reader.onload = () => {

            const result = String(reader.result);

            const base64 = result.split(",")[1];

            if (!base64) {

                reject(
                    new Error("File encoding failed.")
                );

                return;

            }

            resolve(base64);

        };

        reader.onerror = () => {

            reject(
                new Error("Unable to read document.")
            );

        };

        reader.readAsDataURL(file);

    });

}


// ==================================================
// 14. LOADING STATE
// ==================================================

function setLoading(loading) {

    isExtracting = loading;

    $("loader").hidden = !loading;

    $("extract").disabled = loading;

    $("file").disabled = loading;

    $("camera").disabled = loading;

    $("type").disabled = loading;

    $("endpoint").disabled = loading;

    $("confirm").disabled = loading;

    $("extract").textContent = loading
        ? "Extracting..."
        : "Extract Details";

}


// ==================================================
// 15. EXTRACT BUTTON EVENT
// ==================================================

$("extract").addEventListener(
    "click",
    extractDocument
);


// ==================================================
// 16. INVOKE AWS EXTRACTION API
// ==================================================

async function extractDocument() {

    if (isExtracting) return;

    if (!selectedFile) {

        showStatus(
            "Please select a document first.",
            "error"
        );

        return;

    }

    const endpoint = $("endpoint").value.trim();

    // Validate API endpoint.

    try {

        const url = new URL(endpoint);

        if (url.protocol !== "https:") {

            throw new Error("HTTPS required.");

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

    const controller = new AbortController();

    const timeout = setTimeout(
        () => controller.abort(),
        120000
    );

    try {

        // Prepare original file.
        // SVG is converted to PNG here.

        const prepared = await prepareDocument(
            selectedFile
        );

        showStatus("Preparing document for AWS...");

        const base64Data = await convertToBase64(
            prepared.file
        );

        // Existing Lambda 1 request contract.

        const requestBody = {

            documentType: $("type").value,

            mimeType: prepared.mimeType,

            data: base64Data

        };

        showStatus(
            "Amazon Nova 2 Lite is extracting document details..."
        );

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

        // Handle wrapped Lambda response if required.

        if (typeof data.body === "string") {

            data = JSON.parse(data.body);

        }

        if (data.error) {

            throw new Error(data.error);

        }

        validateExtractionResponse(data);

        extractionResult = data;

        // Add frontend processing diagnostics.

        extractionResult.diagnostics = {

            ...(data.diagnostics || {}),

            frontend: {

                originalFormat: prepared.originalFormat,

                submittedFormat: prepared.mimeType,

                originalSizeBytes: selectedFile.size,

                submittedSizeBytes: prepared.file.size,

                svgConvertedToPNG: prepared.converted

            }

        };

        renderExtractedFields();

        showStatus(

            "Extraction complete. " +

            "Please verify all values against the original document.",

            "success"

        );

    } catch (error) {

        if (error.name === "AbortError") {

            showStatus(

                "Extraction request timed out. " +

                "Please check API Gateway and Lambda timeouts.",

                "error"

            );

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


// ==================================================
// 17. VALIDATE LAMBDA RESPONSE
// ==================================================

function validateExtractionResponse(data) {

    if (!data || typeof data !== "object") {

        throw new Error(
            "Invalid extraction response."
        );

    }

    if (typeof data.documentType !== "string") {

        throw new Error(
            "Document type is missing from the response."
        );

    }

    if (!Array.isArray(data.fields)) {

        throw new Error(
            "Response does not contain extracted fields."
        );

    }

    const usedKeys = new Set();

    for (const field of data.fields) {

        if (
            !field ||
            typeof field.key !== "string" ||
            typeof field.label !== "string" ||
            typeof field.value !== "string" ||
            !field.key.trim() ||
            !field.label.trim()
        ) {

            throw new Error(
                "Invalid field structure returned by Lambda."
            );

        }

        if (usedKeys.has(field.key)) {

            throw new Error(
                "Duplicate internal field key returned by Lambda."
            );

        }

        usedKeys.add(field.key);

    }

}


// ==================================================
// 18. DYNAMIC REVIEW DETAILS
// ==================================================

function renderExtractedFields() {

    const container = $("fields");

    container.replaceChildren();

    const documentType = extractionResult.documentType;

    $("detectedType").textContent =

        "Detected Document: " +

        (
            DOCUMENT_NAMES[documentType] ||
            documentType
        );

    extractionResult.fields.forEach((field, index) => {

        // Hide absent optional fields.

        if (!field.required && !field.value.trim()) {

            return;

        }

        const wrapper = document.createElement("div");

        wrapper.className = "field";

        // Dynamic label returned by Lambda 2.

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

        input.autocomplete = "off";

        input.spellcheck = false;

        input.addEventListener("input", () => {

            field.value = input.value;

            updateMappedJSON();

        });

        wrapper.appendChild(label);

        wrapper.appendChild(input);

        // Stable internal key.

        const internalKey = document.createElement("small");

        internalKey.className = "field-key";

        internalKey.textContent =

            "Internal key: " + field.key;

        wrapper.appendChild(internalKey);

        // Show label source for testing.

        if (field.labelSource) {

            const labelSource =
                document.createElement("small");

            labelSource.className = "field-key";

            labelSource.textContent =

                "Label source: " + field.labelSource;

            wrapper.appendChild(labelSource);

        }

        // Show validation or mapping warnings.

        if (field.warning) {

            input.classList.add("warning-input");

            const warning = document.createElement("small");

            warning.className = "warning";

            warning.textContent = "⚠ " + field.warning;

            wrapper.appendChild(warning);

        }

        container.appendChild(wrapper);

    });

    // Raw output from Lambda 1.

    $("raw").textContent = JSON.stringify(

        extractionResult.raw || {},

        null,

        2

    );

    // Extraction and filtering diagnostics.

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


// ==================================================
// 19. GENERATE NORMALIZED FAMILYKIT JSON
// ==================================================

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


// ==================================================
// 20. UPDATE MAPPED JSON PREVIEW
// ==================================================

function updateMappedJSON() {

    $("mapped").textContent = JSON.stringify(

        getMappedData(),

        null,

        2

    );

}


// ==================================================
// 21. CONFIRM AND EXPORT JSON
// ==================================================

$("confirm").addEventListener("click", () => {

    if (!extractionResult || isExtracting) return;

    const missingFields = extractionResult.fields.filter(

        field => field.required && !field.value.trim()

    );

    if (missingFields.length > 0) {

        alert(

            "Please complete required fields:\n" +

            missingFields

                .map(field => field.label)

                .join("\n")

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

        extractionResult.documentType +

        "-confirmed.json";

    document.body.appendChild(link);

    link.click();

    link.remove();

    setTimeout(() => {

        URL.revokeObjectURL(downloadURL);

    }, 1000);

    alert("Confirmed JSON exported successfully.");

});


// ==================================================
// 22. CLEANUP
// ==================================================

window.addEventListener("beforeunload", () => {

    releasePreview();

});
