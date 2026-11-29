/**
 * Standalone Anti-DMCA & Anti-Censorship Plugin for Lampa
 * 
 * Совместим со всеми версиями Лампы (webOS, Tizen, Android TV, ПК, Браузер)
 * Снимает блокировки правообладателей (DMCA), региональные ограничения (ЛГБТ)
 * и возвращает онлайн-просмотр без вмешательства в работу TMDB прокси.
 */
(function () {
    'use strict';

    if (window.__lampa_anti_dmca_installed) return;
    window.__lampa_anti_dmca_installed = true;

    // 1. Защита от бага Лампы `countries.join is not a function`
    if (typeof String.prototype.join !== 'function') {
        String.prototype.join = function () {
            return this.toString();
        };
    }

    // 2. Безопасная заглушка для Android на платформах без Android (webOS, Tizen, ПК)
    if (typeof window.Android === 'undefined') {
        window.Android = {
            openBrowser: function (url) {
                try {
                    window.open(url, '_blank');
                } catch (e) {}
            }
        };
    }

    // 3. Блокировка клиентских списков цензуры (DMCA и ЛГБТ)
    function lockSettings() {
        try {
            if (!window.lampa_settings) window.lampa_settings = {};
            if (!window.lampa_settings.disable_features) window.lampa_settings.disable_features = {};

            window.lampa_settings.disable_features.dmca = true;
            window.lampa_settings.disable_features.lgbt = true;
            window.lampa_settings.disable_features.kinopoisk = true;

            try {
                Object.defineProperty(window.lampa_settings, 'dcma', {
                    get: function () { return false; },
                    set: function () {},
                    configurable: true,
                    enumerable: true
                });
            } catch (e) {
                window.lampa_settings.dcma = false;
            }

            try {
                Object.defineProperty(window.lampa_settings, 'lgbt', {
                    get: function () { return false; },
                    set: function () {},
                    configurable: true,
                    enumerable: true
                });
            } catch (e) {
                window.lampa_settings.lgbt = false;
            }
        } catch (e) {}
    }

    lockSettings();

    // 4. Очистка карточки от блокировок и нормализация полей
    function unblock(card) {
        if (!card || typeof card !== 'object') return card;
        card.blocked = false;
        card.lgbt = false;

        // Нормализация названия для фильмов и сериалов
        var title = card.title || card.name || card.original_title || card.original_name || '';
        if (typeof card.title !== 'string' || !card.title) card.title = title;
        if (typeof card.name !== 'string' || !card.name) card.name = title;

        if (typeof card.overview !== 'string') card.overview = card.overview || '';
        if (typeof card.tagline !== 'string') card.tagline = card.tagline || '';

        if (!card.production_countries || !Array.isArray(card.production_countries)) {
            card.production_countries = [];
        }
        if (!card.genres || !Array.isArray(card.genres)) {
            card.genres = [];
        }
        if (!card.production_companies || !Array.isArray(card.production_companies)) {
            card.production_companies = [];
        }

        if (card.movie && typeof card.movie === 'object') {
            unblock(card.movie);
        }
        return card;
    }

    function wrapFull(targetObj, fnName) {
        if (targetObj && targetObj[fnName] && !targetObj[fnName].__anti_dmca) {
            var orig = targetObj[fnName];
            targetObj[fnName] = function (params, oncomplete, onerror) {
                return orig.call(targetObj, params, function (data) {
                    if (data) {
                        if (data.movie) unblock(data.movie);
                        unblock(data);
                    }
                    if (oncomplete) oncomplete(data);
                }, onerror);
            };
            targetObj[fnName].__anti_dmca = true;
        }
    }

    function init() {
        var L = window.Lampa;
        if (!L) return;

        lockSettings();

        // 1. Отключаем проверку DMCA в Utils (чтобы TMDB не вызывал onerror() при открытии)
        if (L.Utils) {
            L.Utils.dcma = function () {
                return false;
            };
        }

        // 2. Снимаем флаги blocked и нормализуем карточку в Api.full
        if (L.Api) {
            wrapFull(L.Api, 'full');
            if (L.Api.sources && L.Api.sources.tmdb) {
                wrapFull(L.Api.sources.tmdb, 'full');
            }
        }

        // 3. Страховка TMDB.parseCountries: всегда возвращать массив
        if (L.TMDB && typeof L.TMDB.parseCountries === 'function' && !L.TMDB.parseCountries.__anti_dmca) {
            var origParseCountries = L.TMDB.parseCountries;
            L.TMDB.parseCountries = function () {
                try {
                    var res = origParseCountries.apply(this, arguments);
                    return Array.isArray(res) ? res : [];
                } catch (e) {
                    return [];
                }
            };
            L.TMDB.parseCountries.__anti_dmca = true;
        }
        if (L.Api && L.Api.sources && L.Api.sources.tmdb && typeof L.Api.sources.tmdb.parseCountries === 'function' && !L.Api.sources.tmdb.parseCountries.__anti_dmca) {
            var origParseCountries2 = L.Api.sources.tmdb.parseCountries;
            L.Api.sources.tmdb.parseCountries = function () {
                try {
                    var res2 = origParseCountries2.apply(this, arguments);
                    return Array.isArray(res2) ? res2 : [];
                } catch (e) {
                    return [];
                }
            };
            L.Api.sources.tmdb.parseCountries.__anti_dmca = true;
        }

        // 4. Отключаем перехват карточек Кинопоиском (возвращает кнопки плееров и балансеров)
        if (L.ServiceKinopoisk) {
            L.ServiceKinopoisk.find = function () {
                return null;
            };
            L.ServiceKinopoisk.available = function () {
                return false;
            };
            if (L.ServiceKinopoisk.allow) {
                L.ServiceKinopoisk.allow = function () {
                    return [];
                };
            }
        }

        // 5. Отключаем ключевые слова для ЛГБТ блокировки
        if (window.Keys && window.Keys.lgbt) {
            window.Keys.lgbt = [];
        }

        // 6. Отключаем блокировку в хранилище Storage
        if (L.Storage) {
            try {
                L.Storage.set('lgbt_content_block', false);
                var origField = L.Storage.field;
                if (origField && !origField.__anti_dmca) {
                    L.Storage.field = function (name) {
                        if (name === 'lgbt_content_block') return false;
                        return origField.apply(this, arguments);
                    };
                    L.Storage.field.__anti_dmca = true;
                }
            } catch (e) {}
        }

        // 7. Снимаем флаги блокировки во всех событиях карточки
        if (L.Listener && !L.Listener.__anti_dmca_installed) {
            L.Listener.follow('full', function (e) {
                if (!e) return;
                if (e.data) unblock(e.data);
                if (e.object) {
                    if (e.object.card) unblock(e.object.card);
                    if (e.object.movie) unblock(e.object.movie);
                }
            });

            L.Listener.follow('activity', function (e) {
                if (e && e.object && e.object.card) {
                    unblock(e.object.card);
                }
            });

            L.Listener.__anti_dmca_installed = true;
        }
    }

    init();
    setInterval(init, 2000);

    if (window.appready) {
        init();
    } else if (window.Lampa && Lampa.Listener) {
        Lampa.Listener.follow('app', function (e) {
            if (e.type === 'ready') init();
        });
    } else {
        document.addEventListener('DOMContentLoaded', init);
    }

    console.log('[Anti-DMCA]', 'Плагин обхода блокировок успешно запущен.');
})();
