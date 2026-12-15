/*
 * Copyright (c) 2026 by Christian Kellner.
 * Licensed under Apache-2.0 with Commons Clause and Attribution/Naming Clause
 */

/**
 * post something to our backend.
 *
 * @param url
 * @param data based on the content type, you need to make sure to parse in the proper data
 * @param contentType default is json
 * @returns {Promise}
 */
export function xhrPost(url, data, contentType = 'application/json; charset=utf-8', isJson = true) {
  return executePostOrPutCall(url, contentType, data, isJson, true);
}
/**
 * put request to backend.
 *
 * @param url
 * @param data based on the content type, you need to make sure to parse in the proper data
 * @param contentType default is json
 * @returns {Promise}
 */
export function xhrPut(url, data, contentType = 'application/json; charset=utf-8', isJson = true) {
  return executePostOrPutCall(url, contentType, data, isJson, false);
}
function executePostOrPutCall(url, contentType, data, isJson, isPost) {
  return new Promise((resolve, reject) => {
    fetch(url, {
      method: isPost ? 'POST' : 'PUT',
      cache: 'no-cache',
      credentials: 'include',
      mode: 'cors',
      headers: {
        'Content-Type': contentType,
      },
      body: data == null ? JSON.stringify({}) : JSON.stringify(data),
    })
      .then((response) => (isJson ? parseJSON(response) : response))
      .then((response) => resolve(response))
      .catch((error) => {
        reject(error);
      });
  });
}
/**
 * get request to backend
 * returns a Promise with
 * {
 *     status: statusCode,
 *     json: values
 * }
 *
 * if an error occurs, the promise rejects with
 * {
 *     json: errors: ['error', 'error']
 * }
 * @param url
 * @param contentType
 * @param isJson
 * @returns {Promise}
 */
export function xhrGet(url, contentType = 'application/json; charset=utf-8', isJson = true) {
  return new Promise((resolve, reject) => {
    fetch(url, {
      credentials: 'include',
      mode: 'cors',
      headers: {
        'Content-Type': contentType,
      },
    })
      .then((response) => (isJson ? parseJSON(response) : response))
      .then((response) => resolve(response))
      .catch((error) => {
        reject(error);
      });
  });
}
/**
 * delete request to backend
 * returns a Promise with
 * {
 *     status: statusCode,
 *     json: values
 * }
 *
 * if an error occurs, the promise rejects with
 * {
 *     json: errors: ['error', 'error']
 * }
 * @param url
 * @param data
 * @returns {Promise}
 */
export function xhrDelete(url, data, contentType = 'application/json; charset=utf-8') {
  return new Promise((resolve, reject) => {
    fetch(url, {
      method: 'DELETE',
      credentials: 'include',
      mode: 'cors',
      body: data == null ? JSON.stringify({}) : JSON.stringify(data),
      headers: {
        'Content-Type': contentType,
      },
    })
      .then((response) => parseJSON(response))
      .then((response) => resolve(response))
      // Rejects with the same `{ status, json }` shape as the other helpers. It used to reject
      // with a bare string or `{ errors: [...] }`, so callers reading `error.message` (which none
      // of the shapes ever carried) always fell through to their generic message.
      .catch((error) => reject(error));
  });
}
/**
 * Pull a human-readable message out of a rejected request.
 *
 * All four helpers reject with `{ status, json }`, and the backend puts its explanation under
 * either `error` or `message` depending on the route. Callers used to read `error.message`, which
 * no rejection shape ever carried, so a real server message ("you cannot remove the demo job")
 * was always replaced by a generic one.
 *
 * @param {unknown} rejection - Whatever the helper rejected with.
 * @param {string} fallback - Shown when the response carried no message.
 * @returns {string}
 */
export function errorMessage(rejection, fallback) {
  const json = rejection?.json;
  const message = json?.error ?? json?.message;
  return typeof message === 'string' && message.length > 0 ? message : fallback;
}

function parseJSON(response) {
  return new Promise((resolve, reject) =>
    response
      .text()
      .then((text) => {
        //some responses doesn't contain a body. .json() would throw errors here...
        const json = text != null && text.length > 0 ? JSON.parse(text) : {};
        if (response.ok) {
          resolve({
            status: response.status,
            json,
          });
        } else {
          // A 401 means the session expired (or was never valid). Broadcast it so the app can
          // drop the cached user and redirect to login instead of leaving the UI stuck. Without
          // this, a 401 just rejects and callers like the news popup get stuck open forever.
          if (response.status === 401 && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('fredy:unauthorized'));
          }
          // Refused because an administrator migrates the database: DbMigrationNotice says so.
          if (response.status === 503 && json?.code === 'db-migration' && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('fredy:db-migration'));
          }
          reject({
            status: response.status,
            json,
          });
        }
      })
      .catch((error) => reject('Error while trying to parse json.', error)),
  );
}
