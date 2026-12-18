self.importScripts(self.location.protocol + '//' + self.location.host + "/static/EasyChatApp/js/FuzzySearch.js" );

var fuzzyhound = ""
var hx4ok = true;
var hx4;
var hx4n = "k9m2x7p4"
var hx4s = "n3q8w1v6"
var hx4k = "r5t2y8u1"
var hx4init = false

self.onmessage = function (event) {
    var data = JSON.parse(event.data)
    
    if (data.id == 'initialize') {
        hx4open();
    } else if (data.id == 'search') {

        var result = search_for_suggestion(data.value);
        postMessage(JSON.stringify({
            id: 'search_res',
            value: result,
        }));
    }
}

function initialize_fuzzy_search(suggestion_list) {
    fuzzyhound = new FuzzySearch({output_limit: 20, output_map:"alias"});
    fuzzyhound.setOptions({
        source: suggestion_list,
        keys: ["key"],
        score_test_fused: true,
        score_per_token: true,
        score_acronym:true,
    })
}

function search_for_suggestion(val) {
    if (!fuzzyhound || typeof fuzzyhound.search !== "function" || !fuzzyhound.source) {
        get_messages_from_local();
        return [];
    }
    fuzzyhound.search(val)
    var results_fuzzy = fuzzyhound.results
    if (!results_fuzzy || typeof results_fuzzy.sort !== "function") {
        return [];
    }
    results_fuzzy.sort(function (first, second) {
        return second["_item"]["count"] - first["_item"]["count"];
    });

    return results_fuzzy;
}

/* Index store */

function hx4open() {
    self.indexedDB = self.indexedDB || self.mozIndexedDB || self.webkitIndexedDB || self.msIndexedDB;
    self.IDBTransaction = self.IDBTransaction || self.webkitIDBTransaction || self.msIDBTransaction || { READ_WRITE: "readwrite" };
    self.IDBKeyRange = self.IDBKeyRange || self.webkitIDBKeyRange || self.msIDBKeyRange;

    if (!self.indexedDB) {
        console.log("Your browser doesn't support a stable version of IndexedDB.");
        hx4ok = false;
        return;
    }

    // Version 2: create store if missing (v1 could be opened empty without onupgradeneeded).
    var openRequest = self.indexedDB.open(hx4n, 2);

    openRequest.onerror = function () {
        hx4ok = false
        console.error("Error", openRequest.error);
    };

    openRequest.onsuccess = function (event) {
        hx4 = event.target.result;
        get_messages_from_local()
    };

    openRequest.onupgradeneeded = function (event) {
        hx4 = event.target.result;
        if (!hx4.objectStoreNames.contains(hx4s)) {
            var suggestion_list_store = hx4.createObjectStore(hx4s, { autoIncrement: true });
            suggestion_list_store.createIndex('p1', 'p1', { unique: false });
        }
    };
}

function hx4os(store_name, mode) {
    try {
        if (!hx4) {
            return -1;
        }
        var tx = hx4.transaction(store_name, mode);
        return tx.objectStore(store_name);
    } catch (err) {
        console.log(err);
        return -1
    }
}

function update_suggestion_list(){
    if(hx4init){
        return
    }
    postMessage(JSON.stringify({
        id: 'check_and_update_suggestion_list',
        value: "suggestion_list_empty_need_to_update_index_store",
    }));
    hx4init = true
}

function get_messages_from_local() {
    try {
        var suggestion_list_store = hx4os(hx4s, 'readwrite');
        if (suggestion_list_store === -1 || !suggestion_list_store) {
            update_suggestion_list();
            return;
        }
        var index = suggestion_list_store.index('p1');
        var hx4r = IDBKeyRange.only(hx4k);
        var data = []
        index.openCursor(hx4r, "next").onsuccess = function (event) {
            var cursor = event.target.result;
            if (cursor) {
                is_data_present = true;
                data.push(cursor.value)
                cursor.continue();
                suggestion_list = data[0]['suggestion_list']
                initialize_fuzzy_search(suggestion_list);
            }else if(cursor==null){
                update_suggestion_list()
            }
        };
    } catch (err) {
        console.log(err);
    }
}
