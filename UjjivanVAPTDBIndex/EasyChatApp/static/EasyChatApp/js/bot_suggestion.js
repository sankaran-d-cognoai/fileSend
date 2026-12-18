var count_of_chunk = 0
var total_length_of_chunk = 0
var suggestion_list = []
var hx4;
var hx4n = "k9m2x7p4"
var hx4s = "n3q8w1v6"
var hx4k = "r5t2y8u1"
var is_get_suggestion_going_on = false
////////////////////////////////// utility function starts  ////////////////////////////////////// 

function get_time_in_seconds_from_datetime(date_time){

    let date = new Date(date_time)
    let seconds = Math.floor(date.getTime() / 1000);

    return seconds
}

function are_suggestions_to_be_fetched_from_server(){

    let last_bot_time_from_server = get_time_in_seconds_from_datetime(BOT_LAST_UPDATED_TIME)

    // get_cookie comes from theme3.js (loaded after this file); skip until available
    if (typeof get_cookie !== "function") {
        return false;
    }
    
    if(last_bot_time_from_server != get_cookie('last_bot_updated_time')){
        count_of_chunk = 0
        return true
    }

    return false
}

function hx4open(on_ready) {

    window.indexedDB = window.indexedDB || window.mozIndexedDB || window.webkitIndexedDB || window.msIndexedDB;
    window.IDBTransaction = window.IDBTransaction || window.webkitIDBTransaction || window.msIDBTransaction || {READ_WRITE: "readwrite"};
    window.IDBKeyRange = window.IDBKeyRange || window.webkitIDBKeyRange || window.msIDBKeyRange;

    if (!window.indexedDB) {
        console.log("Your browser doesn't support a stable version of IndexedDB.");
        hx4ok = false;
        return;
    }
    var openRequest = window.indexedDB.open(hx4n, 1);

    openRequest.onerror = function () {
        hx4ok = false        
        console.error("Error", openRequest.error);
    };

    openRequest.onsuccess = function (event) {
        hx4 = event.target.result;
        if (typeof on_ready === "function") {
            on_ready(hx4);
        }
    };
    openRequest.onupgradeneeded = function (event) {
        hx4 = event.target.result;
        switch (event.oldVersion) {
            case 0:
                //when user has no database
                // for debugging
                console.log("new suggestion index store is cretaed now ")
                suggestion_list_store = hx4.createObjectStore(hx4s, { autoIncrement: true });
                suggestion_list_store.createIndex('p1', 'p1', { unique: false });
        }
    };

}

function load_storage(){
    try {
        if (window.localStorage.getItem('word_mapper_list') != null) {
            window.localStorage.removeItem('word_mapper_list');
            window.localStorage.removeItem('autocorrect_bot_replace')
        }
    } catch (error) {
        console.log(error)
    }

    // Open store first, then clear — never transaction before onsuccess
    hx4open(function () {
        hx4del(hx4s);
    });
}

function custom_decrypt(msg_string) {

    var payload = msg_string.split(".");
    var key = payload[0];
    var decrypted_data = payload[1];
    var decrypted = EasyChatCryptoJS.AES.decrypt(decrypted_data, EasyChatCryptoJS.enc.Utf8.parse(key), { iv: EasyChatCryptoJS.enc.Base64.parse(payload[2]) });
    return decrypted.toString(EasyChatCryptoJS.enc.Utf8);
}



function hx4os(store_name, mode) {
    try{
        if (!hx4) {
            return -1;
        }
        var tx = hx4.transaction(store_name, mode);
        return tx.objectStore(store_name);
    }catch(err){
        console.log(err)
        return -1
    }
}

function hx4add(data, store_name) {
    var hx4o = hx4os(store_name, 'readwrite');
    var req;

    try {
        req = hx4o.add(data);
    } catch (error) {
        console.log(error);
    }

    req.onsuccess = function (evt) {
        console.log("saved data to local store!");
    };
    req.onerror = function () {
        console.error("error in saving data to local store: ", this.error);
    };
}

function hx4del(store_name) {
    var suggestion_list_store = hx4os(store_name, 'readwrite');
    if(suggestion_list_store != -1){
        var index = suggestion_list_store.index('p1');
        var hx4r = IDBKeyRange.only(hx4k);
        index.openCursor(hx4r, "next").onsuccess = function (event) {
            var cursor = event.target.result;
            if (cursor) {
                request = cursor.delete();

                request.onsuccess = function() {
                    console.log('deleted message successfully!');
                }
                cursor.continue();
            }
        };
    }
}

function get_suggestions_from_server() {

    var json_string = JSON.stringify({
        bot_id: BOT_ID,
        count_of_chunk: count_of_chunk
    });
    json_string = encrypt_variable(json_string);
    json_string = encodeURIComponent(json_string);
    is_get_suggestion_going_on = true
    var xhttp = new XMLHttpRequest();
    var params = 'json_string=' + json_string
    xhttp.open("POST", "/chat/get-data-suggestions/", true);
    xhttp.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
    xhttp.onreadystatechange = function() {
        if (this.readyState == 4 && this.status == 200) {
            response = JSON.parse(this.responseText);
            response = custom_decrypt(response)
            response = JSON.parse(response);
            if (response["status"] == 200) {
                suggestion_list_response = JSON.parse(response["sentence_list"]);
                word_mapper_list = JSON.parse(response["word_mapper_list"]);
                total_length_of_chunk = response["total_length_of_chunk"]
                suggestion_list = suggestion_list.concat(suggestion_list_response)
                hx4del(hx4s)
                suggestion_list_dict = {
                    'p1': hx4k,
                    'suggestion_list': suggestion_list,
                }
                hx4add(suggestion_list_dict,hx4s)
                window.localStorage['word_mapper_list'] = JSON.stringify(word_mapper_list)
                count_of_chunk = count_of_chunk + 1
                if (total_length_of_chunk > 1 && count_of_chunk != total_length_of_chunk){
                    // adding some delay in the api calls to try to minimize the very frequent load on the server
                    setTimeout(function(){
                        get_suggestions_from_server()
                    }, 2000)
                }
                is_get_suggestion_going_on = false
            }else{
                console.log("Error in getting suggestions")
                is_get_suggestion_going_on = false
            }
        }
    }
    xhttp.send(params);
}

$( document ).ready(function() {    

    load_storage();
    if (are_suggestions_to_be_fetched_from_server()){
        get_suggestions_from_server();
    }
    if (typeof set_cookie === "function" && typeof BOT_LAST_UPDATED_TIME !== "undefined") {
        set_cookie("last_bot_updated_time", get_time_in_seconds_from_datetime(BOT_LAST_UPDATED_TIME));
    }

});

(function (exports) {

    function hx4sync(){
        if(is_get_suggestion_going_on){
            return
        }
        count_of_chunk = 0
        get_suggestions_from_server()
            
    }
    
    exports.hx4sync = hx4sync;  
})(window)
//////////////////////////////// utility function ends //////////////////////////////////
