/**
 * Standalone Anti-DMCA & Anti-Censorship Plugin for Lampa
 * 
 * Совместим с любой версией Лампы (LG webOS, Samsung Tizen, Android TV, ПК, Браузер)
 * Снимает блокировки правообладателей (DMCA), региональные ограничения (ЛГБТ)
 * и отключение кнопок онлайн-плееров сервисом Кинопоиска.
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

    // 2. Безопасная полифилл-заглушка для Android на любых платформах (WebOS, Tizen, ПК, браузер)
    if (typeof window.Android === 'undefined') {
        window.Android = {
            openBrowser: function (url) {
                try {
                    window.open(url, '_blank');
                } catch (e) {}
            }
        };
    }

    // 3. Блокировка флагов цензуры в глобальных настройках Lampa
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

    // 4. Очистка карточки и метаданных от блокировок + полная нормализация полей
    function cleanCard(card) {
        if (!card || typeof card !== 'object') return card;
        card.blocked = false;
        card.lgbt = false;

        // Нормализация названий (в сериалах TMDB даёт name, а в фильмах title; отсутствие title роняет Лампу)
        var title = card.title || card.name || card.original_title || card.original_name || '';
        if (typeof card.title !== 'string' || !card.title) card.title = title;
        if (typeof card.name !== 'string' || !card.name) card.name = title;
        if (typeof card.original_title !== 'string' || !card.original_title) card.original_title = card.original_name || card.title || '';
        if (typeof card.original_name !== 'string' || !card.original_name) card.original_name = card.original_title || card.name || '';

        if (typeof card.overview !== 'string') card.overview = card.overview || '';
        if (typeof card.tagline !== 'string') card.tagline = card.tagline || '';

        // Страховка обязательных массивов для шаблонов Лампы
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
            cleanCard(card.movie);
        }
        return card;
    }

    function init() {
        var L = window.Lampa;
        if (!L) return;

        lockSettings();

        // Отключаем проверку dcma в Utils
        if (L.Utils) {
            L.Utils.dcma = function () {
                return false;
            };
        }

        // Страховка TMDB.parseCountries: всегда возвращать массив
        if (L.TMDB && typeof L.TMDB.parseCountries === 'function' && !L.TMDB.parseCountries.__anti_dmca) {
            var origParseCountries = L.TMDB.parseCountries;
            L.TMDB.parseCountries = function (movie) {
                try {
                    var res = origParseCountries.apply(this, arguments);
                    return Array.isArray(res) ? res : [];
                } catch (e) {
                    return [];
                }
            };
            L.TMDB.parseCountries.__anti_dmca = true;
        }

        // Страховка источников Api.sources (tmdb / cub)
        if (L.Api && L.Api.sources) {
            for (var sourceKey in L.Api.sources) {
                var src = L.Api.sources[sourceKey];
                if (src && typeof src.parseCountries === 'function' && !src.parseCountries.__anti_dmca) {
                    (function (s) {
                        var orig = s.parseCountries;
                        s.parseCountries = function () {
                            try {
                                var r = orig.apply(this, arguments);
                                return Array.isArray(r) ? r : [];
                            } catch (e) {
                                return [];
                            }
                        };
                        s.parseCountries.__anti_dmca = true;
                    })(src);
                }
            }
        }

        // Отключаем перехват карточек сервисом Кинопоиска
        // (из-за этого Lampa скрывает события балансеров и пытается вызвать не существующий Android.openBrowser)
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

        // Отключаем ключевые слова для ЛГБТ блокировки
        if (window.Keys && window.Keys.lgbt) {
            window.Keys.lgbt = [];
        }

        // Отключаем блокировку в хранилище Storage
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

        // Перехват Lampa.Api.full с авто-подхватом через TMDB при ошибке или блокировке CUB
        if (L.Api && L.Api.full && !L.Api.full.__anti_dmca) {
            var origApiFull = L.Api.full;

            L.Api.full = function (object, oncomplete, onerror) {
                var method = (object && object.method) || (object && (object.name || object.first_air_date) ? 'tv' : 'movie');
                var params = {};
                for (var key in object) {
                    params[key] = object[key];
                }
                params.method = method;

                function fallbackToTmdb() {
                    if (L.TMDB && typeof L.TMDB.full === 'function') {
                        var tmdbParams = {};
                        for (var k in params) {
                            tmdbParams[k] = params[k];
                        }
                        tmdbParams.source = 'tmdb';

                        L.TMDB.full(tmdbParams, function (tmdbData) {
                            if (tmdbData && (tmdbData.movie || tmdbData.id)) {
                                if (oncomplete) oncomplete(cleanCard(tmdbData));
                            } else if (onerror) {
                                onerror();
                            }
                        }, function (err) {
                            if (onerror) onerror(err);
                        });
                        return true;
                    }
                    return false;
                }

                origApiFull.call(L.Api, params, function (data) {
                    if (data && data.movie && data.movie.blocked) {
                        // Если CUB вернул blocked: true, загружаем полные данные через TMDB
                        if (!fallbackToTmdb()) {
                            if (oncomplete) oncomplete(cleanCard(data));
                        }
                    } else {
                        if (oncomplete) oncomplete(cleanCard(data));
                    }
                }, function (err) {
                    // Если CUB вернул 404/ошибку из-за блокировки, пробуем напрямую TMDB
                    if (!fallbackToTmdb()) {
                        if (onerror) onerror(err);
                    }
                });
            };

            L.Api.full.__anti_dmca = true;
        }

        // Перехват Lampa.TMDB.full
        if (L.TMDB && L.TMDB.full && !L.TMDB.full.__anti_dmca) {
            var origTmdbFull = L.TMDB.full;
            L.TMDB.full = function (params, oncomplete, onerror) {
                return origTmdbFull.call(L.TMDB, params, function (data) {
                    if (oncomplete) oncomplete(cleanCard(data));
                }, onerror);
            };
            L.TMDB.full.__anti_dmca = true;
        }

        // Подписка на системные события Lampa
        if (L.Listener && !L.Listener.__anti_dmca_installed) {
            // События карточки (start, build, complite)
            L.Listener.follow('full', function (e) {
                if (!e) return;
                if (e.data) cleanCard(e.data);
                if (e.object) {
                    if (e.object.card) cleanCard(e.object.card);
                    if (e.object.movie) cleanCard(e.object.movie);
                }
            });

            // Сетевые ответы
            L.Listener.follow('request_secuses', function (e) {
                if (!e || !e.data) return;
                cleanCard(e.data);
                if (Array.isArray(e.data.results)) {
                    for (var i = 0; i < e.data.results.length; i++) {
                        cleanCard(e.data.results[i]);
                    }
                }
            });

            // Смена активности/экрана
            L.Listener.follow('activity', function (e) {
                if (e && e.object && e.object.card) {
                    cleanCard(e.object.card);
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
