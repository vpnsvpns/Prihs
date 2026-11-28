(function () {
    'use strict';

    function startPlugin() {
        if (window.tmdb_proxy_autoswitch) return;
        window.tmdb_proxy_autoswitch = true;

        var VERSION = '1.0.0';
        var TEST_IMG = 't/p/w92/kZXUf4j28UuPv1kccrS3TVwKEoJ.jpg';
        var CHECK_INTERVAL = 3 * 60 * 60 * 1000;
        var BAD_TIMEOUT = 15 * 60 * 1000;
        var PROBE_TIMEOUT = 5000;
        var ERR_WINDOW = 15000;
        var ERR_LIMIT = 4;

        var SERVERS = [
            { id: 'rootu',     name: 'Rootu (rootu.top)',         img: 'tmdb-img.rootu.top/',       api: 'tmdb-api.rootu.top/3/',     https: true },
            { id: 'cubnotrip', name: 'Cubnotrip (cubnotrip.top)', img: 'imagetmdb.cubnotrip.top/',  api: 'apitmdb.cubnotrip.top/3/',  https: true },
            { id: 'imagetmdb', name: 'Imagetmdb (imagetmdb.com)', img: 'imagetmdb.com/',            api: 'apitmdb.cubnotrip.top/3/',  https: true },
            { id: 'cub',       name: 'CUB (cub.red)',             img: 'imagetmdb.cub.red/',        api: 'apitmdb.cub.red/3/',        https: true },
            { id: 'nl',        name: 'Imagetmdb (Голландия)',     img: 'nl.imagetmdb.com/',         api: 'apitmdb.cubnotrip.top/3/',  https: true },
            { id: 'custom',    name: 'Свой адрес',                img: '',                          api: '',                          custom: true },
            { id: 'direct',    name: 'Напрямую в TMDB',           img: 'image.tmdb.org/',           api: 'api.themoviedb.org/3/',     direct: true }
        ];

        function now() { return Date.now(); }
        function proto() { return (window.Lampa && Lampa.Utils && Lampa.Utils.protocol) ? Lampa.Utils.protocol() : (location.protocol === 'https:' ? 'https://' : 'http://'); }
        function isSecure() { return proto().indexOf('https') === 0; }

        function getState() {
            var s = Lampa.Storage.get('tmdb_auto_proxy_state', '{}');
            return (s && typeof s === 'object') ? s : {};
        }

        function saveState(s) {
            Lampa.Storage.set('tmdb_auto_proxy_state', s);
        }

        function getById(id) {
            for (var i = 0; i < SERVERS.length; i++) {
                if (SERVERS[i].id === id) return SERVERS[i];
            }
            return null;
        }

        function getCustomServer() {
            var img = (Lampa.Storage.get('tmdb_auto_custom_img', '') || '').replace(/^https?:\/\//, '');
            var api = (Lampa.Storage.get('tmdb_auto_custom_api', '') || '').replace(/^https?:\/\//, '');
            if (img && img.slice(-1) !== '/') img += '/';
            if (api && api.slice(-1) !== '/') api += '/';
            return {
                id: 'custom',
                name: 'Свой адрес',
                img: img,
                api: api || 'tmdb-api.rootu.top/3/',
                https: true,
                custom: true
            };
        }

        function resolveServer(srv) {
            if (!srv) return null;
            if (srv.custom) return getCustomServer();
            return srv;
        }

        function isServerAllowed(srv) {
            if (!srv) return false;
            var s = resolveServer(srv);
            if (!s.img || !s.api) return false;
            if (isSecure() && s.https === false) return false;
            return true;
        }

        function isServerBad(id) {
            var st = getState()[id];
            return !!(st && st.ok === false && (now() - st.ts) < BAD_TIMEOUT);
        }

        function markServerBad(id) {
            var s = getState();
            s[id] = { ok: false, ms: 0, ts: now() };
            saveState(s);
        }

        function getCurrentServer() {
            var mode = Lampa.Storage.get('tmdb_auto_proxy_mode', 'auto');
            if (mode !== 'auto') {
                var selected = getById(mode);
                if (selected) {
                    var resolved = resolveServer(selected);
                    if (isServerAllowed(resolved)) return resolved;
                }
            }

            var activeId = Lampa.Storage.get('tmdb_auto_proxy_active', '');
            var active = getById(activeId);
            if (active && isServerAllowed(active) && !isServerBad(active.id)) {
                return resolveServer(active);
            }

            for (var i = 0; i < SERVERS.length; i++) {
                var candidate = SERVERS[i];
                if (candidate.custom || candidate.direct) continue;
                if (isServerAllowed(candidate) && !isServerBad(candidate.id)) {
                    return resolveServer(candidate);
                }
            }

            return resolveServer(SERVERS[0]);
        }

        function cleanUrl(url) {
            return url.replace(/([^:])\/{2,}/g, '$1/');
        }

        if (window.Lampa && Lampa.TMDB) {
            Lampa.TMDB.image = function (url) {
                var srv = getCurrentServer();
                var enabled = Lampa.Storage.field('proxy_tmdb');
                if (!enabled || !srv || srv.direct) {
                    return cleanUrl(proto() + 'image.tmdb.org/' + url);
                }
                return cleanUrl(proto() + srv.img + url);
            };

            Lampa.TMDB.api = function (url) {
                var srv = getCurrentServer();
                var enabled = Lampa.Storage.field('proxy_tmdb');
                if (!enabled || !srv || srv.direct) {
                    return cleanUrl(proto() + 'api.themoviedb.org/3/' + url);
                }
                return cleanUrl(proto() + srv.api + url);
            };
        }

        function probeServer(srv, callback) {
            var s = resolveServer(srv);
            if (!isServerAllowed(s)) {
                return callback({ ok: false, ms: 0, reason: 'не задан' });
            }
            var started = now();
            var finished = false;
            var img = new Image();

            var timer = setTimeout(function () {
                if (finished) return;
                finished = true;
                img.onload = img.onerror = null;
                callback({ ok: false, ms: PROBE_TIMEOUT, reason: 'нет ответа' });
            }, PROBE_TIMEOUT);

            img.onload = function () {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                img.onload = img.onerror = null;
                callback({ ok: true, ms: now() - started });
            };

            img.onerror = function () {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                img.onload = img.onerror = null;
                callback({ ok: false, ms: now() - started, reason: 'ошибка' });
            };

            img.src = proto() + s.img + TEST_IMG + '?' + now();
        }

        function checkAllServers(callback) {
            var results = {};
            var idx = 0;

            function checkNext() {
                if (idx >= SERVERS.length) {
                    var s = getState();
                    for (var id in results) {
                        s[id] = { ok: results[id].ok, ms: results[id].ms, ts: now() };
                    }
                    saveState(s);
                    Lampa.Storage.set('tmdb_auto_proxy_last_check', now());
                    if (callback) callback(results);
                    return;
                }

                var srv = SERVERS[idx++];
                probeServer(srv, function (res) {
                    results[srv.id] = res;
                    checkNext();
                });
            }

            checkNext();
        }

        function autoPick(callback) {
            checkAllServers(function (results) {
                var best = null;
                var minMs = 999999;

                for (var i = 0; i < SERVERS.length; i++) {
                    var s = SERVERS[i];
                    if (s.custom || s.direct) continue;
                    var res = results[s.id];
                    if (res && res.ok && res.ms < minMs) {
                        minMs = res.ms;
                        best = s;
                    }
                }

                if (!best && results['custom'] && results['custom'].ok) {
                    best = getById('custom');
                }
                if (!best && results['direct'] && results['direct'].ok) {
                    best = getById('direct');
                }

                var picked = best || SERVERS[0];
                Lampa.Storage.set('tmdb_auto_proxy_active', picked.id);
                if (callback) callback(picked, results);
            });
        }

        function reloadImages() {
            var srv = getCurrentServer();
            if (!srv) return;
            var baseImg = (!Lampa.Storage.field('proxy_tmdb') || srv.direct) ? 'image.tmdb.org/' : srv.img;
            $('img').each(function () {
                var src = this.src || '';
                var match = src.match(/t\/p\/.+$/);
                if (!match) return;
                var cleanPath = match[0].split('?')[0];
                var newSrc = cleanUrl(proto() + baseImg + cleanPath);
                if (newSrc !== src) {
                    this.src = newSrc;
                }
            });
        }

        var errorTimestamps = [];
        function onImageError(e) {
            if (!Lampa.Storage.field('proxy_tmdb')) return;
            var el = e.target || e.srcElement;
            if (!el || el.tagName !== 'IMG') return;

            var srv = getCurrentServer();
            if (!srv || srv.direct) return;

            var host = srv.img.split('/')[0];
            if ((el.src || '').indexOf(host) === -1) return;

            var t = now();
            errorTimestamps.push(t);
            errorTimestamps = errorTimestamps.filter(function (x) { return (t - x) < ERR_WINDOW; });

            if (errorTimestamps.length >= ERR_LIMIT) {
                errorTimestamps = [];
                markServerBad(srv.id);
                console.warn('TMDB Auto Proxy: сбой зеркала ' + srv.name + ', переключаю...');

                for (var i = 0; i < SERVERS.length; i++) {
                    var nextSrv = SERVERS[i];
                    if (nextSrv.id !== srv.id && !nextSrv.custom && !nextSrv.direct && !isServerBad(nextSrv.id)) {
                        Lampa.Storage.set('tmdb_auto_proxy_active', nextSrv.id);
                        reloadImages();
                        if (Lampa.Noty) Lampa.Noty.show('TMDB: переключено на ' + nextSrv.name);
                        break;
                    }
                }

                setTimeout(function () {
                    autoPick(function () {
                        reloadImages();
                    });
                }, 1000);
            }
        }

        if (document.addEventListener) {
            document.addEventListener('error', onImageError, true);
        }

        function getServerOptions() {
            var opts = { auto: 'Автоматически (быстрый доступный)' };
            for (var i = 0; i < SERVERS.length; i++) {
                opts[SERVERS[i].id] = SERVERS[i].name;
            }
            return opts;
        }

        function getStatusLine() {
            var srv = getCurrentServer();
            var mode = Lampa.Storage.get('tmdb_auto_proxy_mode', 'auto');
            var on = Lampa.Storage.field('proxy_tmdb');
            if (!on) return 'Проксирование отключено (запросы идут напрямую).';
            var txt = 'Активен: ' + (srv ? srv.name : '—');
            if (mode === 'auto') txt += ' [Автовыбор]';
            var last = Lampa.Storage.get('tmdb_auto_proxy_last_check', 0);
            if (last) {
                txt += ' · Проверен ' + Math.round((now() - last) / 60000) + ' мин назад';
            }
            return txt;
        }

        var descrStatus = null;
        var descrCheck = null;

        function updateSettingsUI(text) {
            if (descrStatus) descrStatus.text(getStatusLine());
            if (text && descrCheck) descrCheck.text(text);
        }

        if (window.Lampa && Lampa.SettingsApi) {
            Lampa.SettingsApi.addComponent({
                component: 'tmdb_proxy_auto',
                name: 'TMDB Прокси (Авто)',
                icon: '<svg height="36" viewBox="0 0 38 36" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="8" width="34" height="21" rx="3" stroke="white" stroke-width="3"/><line x1="9.5" y1="34.5" x2="29.5" y2="34.5" stroke="white" stroke-width="3" stroke-linecap="round"/><circle cx="19" cy="18" r="5" stroke="white" stroke-width="3"/></svg>'
            });

            Lampa.SettingsApi.addParam({
                component: 'tmdb_proxy_auto',
                param: { name: 'proxy_tmdb', type: 'trigger', 'default': true },
                field: {
                    name: 'Включить проксирование',
                    description: 'Обход блокировок постеров и каталога TMDB'
                },
                onChange: function () {
                    reloadImages();
                    updateSettingsUI();
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'tmdb_proxy_auto',
                param: { name: 'tmdb_auto_proxy_mode', type: 'select', values: getServerOptions(), 'default': 'auto' },
                field: {
                    name: 'Выбор сервера',
                    description: 'Сервер для загрузки постеров и API'
                },
                onRender: function (item) {
                    descrStatus = item.find('.settings-param__descr');
                    setTimeout(updateSettingsUI, 50);
                },
                onChange: function (val) {
                    if (val !== 'auto') {
                        var s = getState();
                        if (s[val]) delete s[val];
                        saveState(s);
                    }
                    reloadImages();
                    updateSettingsUI();
                    if (val === 'auto') {
                        autoPick(function () {
                            reloadImages();
                            updateSettingsUI();
                        });
                    }
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'tmdb_proxy_auto',
                param: { name: 'tmdb_auto_proxy_check_btn', type: 'button' },
                field: {
                    name: 'Проверить и выбрать быстрый',
                    description: 'Измерить скорость всех зеркал и переключиться'
                },
                onRender: function (item) {
                    descrCheck = item.find('.settings-param__descr');
                },
                onChange: function () {
                    updateSettingsUI('Тестирование серверов...');
                    if (Lampa.Noty) Lampa.Noty.show('TMDB: проверка доступности зеркал...');
                    checkAllServers(function (res) {
                        var summary = [];
                        for (var i = 0; i < SERVERS.length; i++) {
                            var s = SERVERS[i];
                            if (res[s.id]) {
                                summary.push(s.name.split(' ')[0] + ': ' + (res[s.id].ok ? res[s.id].ms + 'мс' : 'нет'));
                            }
                        }
                        var line = summary.join(' | ');
                        autoPick(function (winner) {
                            reloadImages();
                            updateSettingsUI(line);
                            if (Lampa.Noty) Lampa.Noty.show('TMDB: активен ' + winner.name);
                        });
                    });
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'tmdb_proxy_auto',
                param: { name: 'tmdb_auto_custom_img', type: 'input', values: '', placeholder: 'tmdb-img.rootu.top/', 'default': '' },
                field: {
                    name: 'Свой сервер постеров',
                    description: 'Используется, если выбран «Свой адрес»'
                },
                onChange: function () { reloadImages(); updateSettingsUI(); }
            });

            Lampa.SettingsApi.addParam({
                component: 'tmdb_proxy_auto',
                param: { name: 'tmdb_auto_custom_api', type: 'input', values: '', placeholder: 'tmdb-api.rootu.top/3/', 'default': '' },
                field: {
                    name: 'Свой сервер API',
                    description: 'Используется, если выбран «Свой адрес»'
                },
                onChange: function () { reloadImages(); updateSettingsUI(); }
            });

            if (Lampa.Settings && Lampa.Settings.listener) {
                Lampa.Settings.listener.follow('open', function (e) {
                    if (e.name === 'tmdb') {
                        e.body.find('[data-parent="proxy"]').remove();
                    }
                    if (e.name === 'tmdb_proxy_auto') {
                        updateSettingsUI();
                    }
                });
            }
        }

        Lampa.Storage.set('proxy_tmdb', true);
        var lastChecked = Lampa.Storage.get('tmdb_auto_proxy_last_check', 0);
        if (!lastChecked || (now() - lastChecked) > CHECK_INTERVAL) {
            setTimeout(function () {
                autoPick(function () { reloadImages(); });
            }, 3000);
        }

        window.TMDBAutoProxy = {
            version: VERSION,
            servers: SERVERS,
            current: getCurrentServer,
            check: checkAllServers,
            pick: autoPick,
            reload: reloadImages
        };

        console.log('TMDB Auto Proxy v' + VERSION + ' готов к работе. Сервер: ' + (getCurrentServer() || {}).name);
    }

    if (window.appready) {
        startPlugin();
    } else {
        function checkReady() {
            if (window.Lampa && window.Lampa.Listener) {
                Lampa.Listener.follow('app', function (e) {
                    if (e.type === 'ready') startPlugin();
                });
            } else {
                setTimeout(checkReady, 50);
            }
        }
        checkReady();
    }
})();
