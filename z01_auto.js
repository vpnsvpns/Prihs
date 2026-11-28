(function () {
    'use strict';

    function startZ01Auto() {
        if (window.z01_auto_plugin_initialized) return;
        window.z01_auto_plugin_initialized = true;

        var VERSION = '1.0.0';
        var CHECK_INTERVAL = 2 * 60 * 60 * 1000;
        var BAD_TIMEOUT = 10 * 60 * 1000;
        var SLOW_REQUEST_TIMEOUT = 4500;
        var PROBE_TIMEOUT = 2500;

        var MIRRORS = [
            { id: 'ru',   name: 'ru.z01.online',   host: 'http://ru.z01.online/',   script: 'http://ru.z01.online/online.js' },
            { id: 'main', name: 'z01.online',      host: 'http://z01.online/',      script: 'http://z01.online/online.js' },
            { id: 'prem', name: 'prem.z01.online', host: 'http://prem.z01.online/', script: 'http://prem.z01.online/online.js' },
            { id: 'rf',   name: 'rf.z01.online',   host: 'http://rf.z01.online/',   script: 'http://rf.z01.online/online.js' },
            { id: 's1',   name: 's1.z01.online',   host: 'http://s1.z01.online/',   script: 'http://s1.z01.online/online.js' },
            { id: 's2',   name: 's2.z01.online',   host: 'http://s2.z01.online/',   script: 'http://s2.z01.online/online.js' },
            { id: 's3',   name: 's3.z01.online',   host: 'http://s3.z01.online/',   script: 'http://s3.z01.online/online.js' }
        ];

        function now() { return Date.now(); }

        function getState() {
            var s = Lampa.Storage.get('z01_auto_state', '{}');
            return (s && typeof s === 'object') ? s : {};
        }

        function saveState(s) {
            Lampa.Storage.set('z01_auto_state', s);
        }

        function getById(id) {
            for (var i = 0; i < MIRRORS.length; i++) {
                if (MIRRORS[i].id === id) return MIRRORS[i];
            }
            return null;
        }

        function isBad(id) {
            var st = getState()[id];
            return !!(st && st.ok === false && (now() - st.ts) < BAD_TIMEOUT);
        }

        function markBad(id) {
            var s = getState();
            s[id] = { ok: false, ms: 0, ts: now() };
            saveState(s);
        }

        function markGood(id, ms) {
            var s = getState();
            s[id] = { ok: true, ms: ms || 0, ts: now() };
            saveState(s);
        }

        function getActiveMirror() {
            var mode = Lampa.Storage.get('z01_auto_mode', 'auto');
            if (mode !== 'auto') {
                var chosen = getById(mode);
                if (chosen) return chosen;
            }

            var activeId = Lampa.Storage.get('z01_auto_active', '');
            var active = getById(activeId);
            if (active && !isBad(active.id)) return active;

            for (var i = 0; i < MIRRORS.length; i++) {
                if (!isBad(MIRRORS[i].id)) return MIRRORS[i];
            }
            return MIRRORS[0];
        }

        function probeMirror(mirror, callback) {
            var started = now();
            var xhr = new XMLHttpRequest();
            var done = false;

            function finish(ok, ms, reason) {
                if (done) return;
                done = true;
                callback({ ok: ok, ms: ms || (now() - started), reason: reason || '' });
            }

            xhr.timeout = PROBE_TIMEOUT;
            xhr.open('GET', mirror.host, true);
            xhr.onload = function () {
                finish(xhr.status >= 200 && xhr.status < 500, now() - started);
            };
            xhr.onerror = function () {
                finish(false, PROBE_TIMEOUT, 'ошибка');
            };
            xhr.ontimeout = function () {
                finish(false, PROBE_TIMEOUT, 'таймаут');
            };

            try {
                xhr.send();
            } catch (e) {
                finish(false, PROBE_TIMEOUT, 'сбой');
            }
        }

        function checkAllMirrors(callback) {
            var results = {};
            var idx = 0;

            function next() {
                if (idx >= MIRRORS.length) {
                    var s = getState();
                    for (var id in results) {
                        s[id] = { ok: results[id].ok, ms: results[id].ms, ts: now() };
                    }
                    saveState(s);
                    Lampa.Storage.set('z01_auto_last_check', now());
                    if (callback) callback(results);
                    return;
                }
                var m = MIRRORS[idx++];
                probeMirror(m, function (res) {
                    results[m.id] = res;
                    next();
                });
            }

            next();
        }

        function autoPick(callback) {
            checkAllMirrors(function (res) {
                var best = null;
                var minMs = 999999;
                for (var i = 0; i < MIRRORS.length; i++) {
                    var m = MIRRORS[i];
                    var r = res[m.id];
                    if (r && r.ok && r.ms < minMs) {
                        minMs = r.ms;
                        best = m;
                    }
                }
                var winner = best || MIRRORS[0];
                Lampa.Storage.set('z01_auto_active', winner.id);
                if (callback) callback(winner, res);
            });
        }

        var scriptLoaded = false;
        function loadZ01Script() {
            if (scriptLoaded || window.lampac_z_plugin) return;
            var isEnabled = Lampa.Storage.get('z01_enabled', true);
            if (!isEnabled) return;

            var mirror = getActiveMirror();
            scriptLoaded = true;

            Lampa.Utils.putScript([mirror.script], function () {
                console.log('Z01 Online loaded from ' + mirror.name);
                if (window.Z01_OWN_VAST) window.Z01_OWN_VAST = [];
            }, function () {
                console.warn('Z01 Online: failed to load from ' + mirror.name + ', trying next...');
                markBad(mirror.id);
                scriptLoaded = false;
                autoPick(function () {
                    loadZ01Script();
                });
            });
        }

        if (Lampa.Reguest && Lampa.Reguest.prototype && Lampa.Reguest.prototype.silent) {
            var originalSilent = Lampa.Reguest.prototype.silent;

            Lampa.Reguest.prototype.silent = function (url, complete, error, post_data, params) {
                if (typeof url === 'string' && url.indexOf('z01.online') !== -1) {
                    var activeMirror = getActiveMirror();
                    var rewrittenUrl = url.replace(/https?:\/\/[^\/]*z01\.online\//, activeMirror.host);

                    var self = this;
                    var completed = false;

                    var slowTimer = setTimeout(function () {
                        if (completed) return;
                        console.warn('Z01 Online: mirror ' + activeMirror.name + ' slow (> 4.5s). Switching mirror...');
                        markBad(activeMirror.id);

                        var nextMirror = null;
                        for (var i = 0; i < MIRRORS.length; i++) {
                            if (MIRRORS[i].id !== activeMirror.id && !isBad(MIRRORS[i].id)) {
                                nextMirror = MIRRORS[i];
                                break;
                            }
                        }
                        if (nextMirror) {
                            Lampa.Storage.set('z01_auto_active', nextMirror.id);
                            if (Lampa.Noty) Lampa.Noty.show('Z01: переключено на ' + nextMirror.name);
                            var fallbackUrl = url.replace(/https?:\/\/[^\/]*z01\.online\//, nextMirror.host);
                            originalSilent.call(self, fallbackUrl, function (res) {
                                if (completed) return;
                                completed = true;
                                if (complete) complete(res);
                            }, error, post_data, params);
                        }
                    }, SLOW_REQUEST_TIMEOUT);

                    var wrappedComplete = function (res) {
                        if (completed) return;
                        completed = true;
                        clearTimeout(slowTimer);
                        if (complete) complete(res);
                    };

                    var wrappedError = function (err) {
                        if (completed) return;
                        completed = true;
                        clearTimeout(slowTimer);
                        markBad(activeMirror.id);

                        var nextMirror = null;
                        for (var i = 0; i < MIRRORS.length; i++) {
                            if (MIRRORS[i].id !== activeMirror.id && !isBad(MIRRORS[i].id)) {
                                nextMirror = MIRRORS[i];
                                break;
                            }
                        }
                        if (nextMirror) {
                            Lampa.Storage.set('z01_auto_active', nextMirror.id);
                            var fallbackUrl = url.replace(/https?:\/\/[^\/]*z01\.online\//, nextMirror.host);
                            originalSilent.call(self, fallbackUrl, complete, error, post_data, params);
                        } else if (error) {
                            error(err);
                        }
                    };

                    return originalSilent.call(this, rewrittenUrl, wrappedComplete, wrappedError, post_data, params);
                }

                return originalSilent.call(this, url, complete, error, post_data, params);
            };
        }

        function getMirrorOptions() {
            var opts = { auto: 'Автоматически (быстрый пинг)' };
            for (var i = 0; i < MIRRORS.length; i++) {
                opts[MIRRORS[i].id] = MIRRORS[i].name;
            }
            return opts;
        }

        function getStatusText() {
            var isEnabled = Lampa.Storage.get('z01_enabled', true);
            if (!isEnabled) return 'Плагин Z01 отключен.';
            var m = getActiveMirror();
            var mode = Lampa.Storage.get('z01_auto_mode', 'auto');
            var txt = 'Активно: ' + (m ? m.name : '—');
            if (mode === 'auto') txt += ' [Автовыбор]';
            var last = Lampa.Storage.get('z01_auto_last_check', 0);
            if (last) {
                txt += ' · Проверен ' + Math.round((now() - last) / 60000) + ' мин назад';
            }
            return txt;
        }

        var descrStatus = null;
        var descrCheck = null;

        function updateUI(text) {
            if (descrStatus) descrStatus.text(getStatusText());
            if (text && descrCheck) descrCheck.text(text);
        }

        if (Lampa.SettingsApi) {
            Lampa.SettingsApi.addComponent({
                component: 'z01_auto',
                name: 'Z01 Онлайн (Авто)',
                icon: '<svg height="36" viewBox="0 0 38 36" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="3" y="4" width="32" height="28" rx="4" stroke="white" stroke-width="3"/><path d="M15 11L25 18L15 25V11Z" fill="white"/></svg>'
            });

            Lampa.SettingsApi.addParam({
                component: 'z01_auto',
                param: { name: 'z01_enabled', type: 'trigger', 'default': true },
                field: {
                    name: 'Включить Z01 Онлайн',
                    description: 'Онлайн просмотр с автовыбором зеркал'
                },
                onChange: function (val) {
                    if (val) {
                        loadZ01Script();
                    } else {
                        Lampa.Noty.show('Для полного отключения перезагрузите приложение');
                    }
                    updateUI();
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'z01_auto',
                param: { name: 'z01_auto_mode', type: 'select', values: getMirrorOptions(), 'default': 'auto' },
                field: {
                    name: 'Выбор зеркала',
                    description: 'Сервер для онлайн просмотра и балансеров'
                },
                onRender: function (item) {
                    descrStatus = item.find('.settings-param__descr');
                    setTimeout(updateUI, 50);
                },
                onChange: function (val) {
                    if (val !== 'auto') {
                        var s = getState();
                        if (s[val]) delete s[val];
                        saveState(s);
                    }
                    updateUI();
                    if (val === 'auto') {
                        autoPick(function () {
                            updateUI();
                        });
                    }
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'z01_auto',
                param: { name: 'z01_check_btn', type: 'button' },
                field: {
                    name: 'Проверить зеркала Z01',
                    description: 'Измерить пинг ко всем зеркалам и выбрать лучший'
                },
                onRender: function (item) {
                    descrCheck = item.find('.settings-param__descr');
                },
                onChange: function () {
                    updateUI('Измеряю пинг серверов...');
                    if (Lampa.Noty) Lampa.Noty.show('Z01: проверка задержки зеркал...');
                    checkAllMirrors(function (res) {
                        var list = [];
                        for (var i = 0; i < MIRRORS.length; i++) {
                            var m = MIRRORS[i];
                            if (res[m.id]) {
                                list.push(m.name.split('.')[0] + ': ' + (res[m.id].ok ? res[m.id].ms + 'мс' : 'нет'));
                            }
                        }
                        autoPick(function (winner) {
                            updateUI(list.join(' | '));
                            if (Lampa.Noty) Lampa.Noty.show('Z01: выбран ' + winner.name);
                        });
                    });
                }
            });

            if (Lampa.Settings && Lampa.Settings.listener) {
                Lampa.Settings.listener.follow('open', function (e) {
                    if (e.name === 'z01_auto') {
                        updateUI();
                    }
                });
            }
        }

        var enabled = Lampa.Storage.get('z01_enabled', true);
        if (enabled) {
            var last = Lampa.Storage.get('z01_auto_last_check', 0);
            if (!last || (now() - last) > CHECK_INTERVAL) {
                autoPick(function () {
                    loadZ01Script();
                });
            } else {
                loadZ01Script();
            }
        }

        window.Z01Auto = {
            version: VERSION,
            mirrors: MIRRORS,
            current: getActiveMirror,
            check: checkAllMirrors,
            pick: autoPick
        };

        console.log('Z01 Auto Plugin v' + VERSION + ' готов к работе. Зеркало: ' + (getActiveMirror() || {}).name);
    }

    if (window.appready) {
        startZ01Auto();
    } else {
        function checkReady() {
            if (window.Lampa && window.Lampa.Listener) {
                Lampa.Listener.follow('app', function (e) {
                    if (e.type === 'ready') startZ01Auto();
                });
            } else {
                setTimeout(checkReady, 50);
            }
        }
        checkReady();
    }
})();
