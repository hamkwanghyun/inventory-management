// ===========================================
// 유통기한 관리 시스템 — Refactored
// ===========================================
document.addEventListener('DOMContentLoaded', function () {

  // ========================================
  // 상수
  // ========================================
  const GAS_WEB_APP_URL = "https://script.google.com/macros/s/AKfycbx2F4BoY78QS7SAlP3oEmmpFdwvy_xmtkhRFk8M7e9thDyxoXir9bndjISglLqEtFvi/exec";

  // 정규식 상수화 (Single Source of Truth)
  const CODE_PATTERN = /^(FC|DY|PT|DD)\d{7}$/;

  // 캐시 유효시간 (30초)
  const CACHE_TTL = 30000;

  // 페이지네이션 단위
  const PAGE_SIZE = 50;

  // 로컬스토리지 대기열 키
  const STAGED_STORAGE_KEY = 'inventory_staged_items';

  // ========================================
  // 상태 (클로저 스코프)
  // ========================================
  let storedPin = "";
  let allProducts = [];
  let stagedItems = [];
  let currentFilter = "폐기";
  let lastFetchTime = 0;
  let searchTimer = null;
  let coldStartTimer = null;
  let currentPage = 1;
  let pendingDeleteItem = null; // 삭제 대기 중인 물품 정보
  let isDeleting = false;       // 삭제 진행 중 중복 방지

  // ========================================
  // DOM 요소 캐싱
  // ========================================
  const DOM = {
    productCode:      document.getElementById('productCode'),
    productName:      document.getElementById('productName'),
    expiryDate:       document.getElementById('expiryDate'),
    receivedDate:     document.getElementById('receivedDate'),
    inspector:        document.getElementById('inspector'),
    pinModal:         document.getElementById('pinModal'),
    pinInput:         document.getElementById('pinInput'),
    floatingBtn:      document.getElementById('floatingBatchBtn'),
    cartSection:      document.getElementById('cartSection'),
    cartList:         document.getElementById('cartList'),
    productList:      document.getElementById('productList'),
    searchInput:      document.getElementById('searchInput'),
    loading:          document.getElementById('loading'),
    entryForm:        document.getElementById('entryForm'),
    tabBtnInput:      document.getElementById('tab-btn-input'),
    tabBtnList:       document.getElementById('tab-btn-list'),
    deleteModal:      document.getElementById('deleteModal'),
    deleteModalMsg:   document.getElementById('deleteModalMessage'),
    deleteCancelBtn:  document.getElementById('deleteCancelBtn'),
    deleteConfirmBtn: document.getElementById('deleteConfirmBtn'),
    deleterInput:     document.getElementById('deleterInput'),
  };

  // ========================================
  // 유틸리티
  // ========================================

  // XSS 방어 유틸리티
  function escapeHTML(str) {
    if (!str) return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // 동적 상태 계산 유틸리티 (서버 수식 부하 제거 및 무결성 보장)
  function calculateStatus(expiryDateStr) {
    if (!expiryDateStr) return "기타";
    var parts = String(expiryDateStr).split('-');
    if (parts.length !== 3) return "기타";

    var expYear = parseInt(parts[0], 10);
    var expMonth = parseInt(parts[1], 10) - 1;
    var expDay = parseInt(parts[2], 10);
    if (isNaN(expYear) || isNaN(expMonth) || isNaN(expDay)) return "기타";

    var today = new Date();
    var monthDiff = (expYear - today.getFullYear()) * 12 + (expMonth - today.getMonth());

    if (monthDiff <= 1) return "폐기";
    if (monthDiff <= 3) return "유통기한 임박상품";
    return "OK";
  }

  // 검색 디바운싱 (입력 시 1페이지로 리셋)
  function debouncedSearch() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      currentPage = 1;
      renderList();
    }, 200);
  }

  // ========================================
  // 대기열(장바구니) localStorage 영속화
  // ========================================
  function loadStagedItems() {
    try {
      var saved = localStorage.getItem(STAGED_STORAGE_KEY);
      stagedItems = saved ? JSON.parse(saved) : [];
    } catch (e) {
      console.warn("대기열 복원 실패:", e);
      stagedItems = [];
    }
    renderCart();
  }

  function saveStagedItems() {
    try {
      localStorage.setItem(STAGED_STORAGE_KEY, JSON.stringify(stagedItems));
    } catch (e) {
      console.error("대기열 저장 실패:", e);
    }
    renderCart();
  }

  // ========================================
  // 초기화
  // ========================================
  function init() {
    // HTML pattern 속성을 JS에서 세팅
    DOM.productCode.pattern = CODE_PATTERN.source;

    // 입고날짜 기본값: 오늘
    DOM.receivedDate.value = new Date().toISOString().substring(0, 10);

    // 조사자 복원
    const savedInspector = localStorage.getItem('lastInspector');
    if (savedInspector) DOM.inspector.value = savedInspector;

    // 대기열(장바구니) 로컬스토리지에서 복원 (새로고침 유실 방지)
    loadStagedItems();

    // 이벤트 바인딩
    bindEvents();

    // PIN 세션 복원 및 데이터 로드
    const localPin = sessionStorage.getItem('userPin');
    if (localPin) {
      storedPin = localPin;
      DOM.pinModal.removeAttribute('open');
      // PIN이 존재하면 백그라운드 데이터 사전 조회
      fetchProducts();
    } else {
      DOM.pinModal.setAttribute('open', true);
    }
  }

  // ========================================
  // 이벤트 일괄 바인딩
  // ========================================
  function bindEvents() {
    // 탭 전환
    DOM.tabBtnInput.addEventListener('click', function () { switchTab('inputTab'); });
    DOM.tabBtnList.addEventListener('click', function () { switchTab('listTab'); });

    // 입고 폼 제출
    DOM.entryForm.addEventListener('submit', addToCart);

    // 검색 입력 (디바운싱 & 페이지 리셋)
    DOM.searchInput.addEventListener('input', debouncedSearch);

    // 플로팅 일괄 전송 버튼
    DOM.floatingBtn.addEventListener('click', submitBatch);

    // 필터 버튼 — 이벤트 위임
    document.querySelector('.filter-group').addEventListener('click', function (e) {
      var btn = e.target.closest('.filter-btn');
      if (btn && btn.dataset.filter) {
        setFilter(btn.dataset.filter);
      }
    });

    // PIN 모달 확인 버튼
    document.querySelector('#pinModal footer button').addEventListener('click', savePin);
    DOM.pinInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') savePin();
    });

    // 상품코드 유효성 검사 메시지
    DOM.productCode.addEventListener('invalid', function () {
      this.setCustomValidity('FC, DY, PT, DD로 시작하는 9자리 코드를 입력해 주세요.');
    });

    // 상품코드 입력: 자동 대문자 변환 + 자동완성 + 유효성 초기화
    DOM.productCode.addEventListener('input', function (e) {
      this.setCustomValidity('');

      var currentCode = e.target.value.toUpperCase().trim();
      e.target.value = currentCode;

      if (CODE_PATTERN.test(currentCode)) {
        var foundProduct = allProducts.find(function (item) { return item.productCode === currentCode; });
        if (foundProduct) {
          DOM.productName.value = foundProduct.productName;
          DOM.productName.style.backgroundColor = "#e6ffed";
          setTimeout(function () { DOM.productName.style.backgroundColor = ""; }, 800);
        }
      }
    });

    // 장바구니 삭제 버튼 — 이벤트 위임
    DOM.cartList.addEventListener('click', function (e) {
      var btn = e.target.closest('.remove-btn');
      if (btn) {
        removeFromCart(parseInt(btn.dataset.index, 10));
      }
    });

    // 물품 카드 삭제 버튼 — 이벤트 위임
    DOM.productList.addEventListener('click', function (e) {
      var btn = e.target.closest('.card-delete-btn');
      if (btn) {
        showDeleteModal(btn);
      }
    });

    // 삭제 모달: 취소 버튼
    DOM.deleteCancelBtn.addEventListener('click', closeDeleteModal);

    // 삭제 모달: 삭제 확인 버튼
    DOM.deleteConfirmBtn.addEventListener('click', confirmDelete);
  }

  // ========================================
  // 데이터 Fetch (콜드 스타트 피드백 & PIN 인증 연동)
  // ========================================
  function fetchProducts(options) {
    var showUI = options && options.showUI;

    if (showUI) {
      DOM.productList.innerHTML = '';
      DOM.loading.style.display = 'block';
      DOM.loading.textContent = '데이터를 불러오는 중...';

      // GAS Cold Start 대응: 2.5초 이상 지연 시 안내 문구 변경
      clearTimeout(coldStartTimer);
      coldStartTimer = setTimeout(function () {
        DOM.loading.innerHTML = '서버를 깨우는 중입니다. 잠시만 기다려 주세요... ⏳';
      }, 2500);
    }

    // PIN 파라미터 전달
    var url = GAS_WEB_APP_URL;
    if (storedPin) {
      url += "?pin=" + encodeURIComponent(storedPin);
    }

    return fetch(url)
      .then(function (res) { return res.json(); })
      .then(function (res) {
        if (res.result === "success") {
          // 데이터의 상태값 보정 (시트 수식 부하 완화 fallback)
          allProducts = res.data.map(function (item) {
            if (!item.status) {
              item.status = calculateStatus(item.expiryDate);
            }
            return item;
          });

          lastFetchTime = Date.now();
          if (showUI) renderList();
        } else {
          if (res.code === "UNAUTHORIZED" || (res.message && res.message.includes("인증 실패"))) {
            sessionStorage.removeItem('userPin');
            storedPin = "";
            DOM.pinModal.setAttribute('open', true);
            if (showUI) alert("인증 실패: 유효하지 않은 비밀번호입니다.");
          } else {
            if (showUI) alert("조회 중 오류 발생: " + res.message);
          }
        }
      })
      .catch(function (err) {
        if (showUI) alert("조회 중 통신 오류가 발생했습니다: " + err);
        else console.log("백그라운드 로드 실패:", err);
      })
      .finally(function () {
        if (coldStartTimer) clearTimeout(coldStartTimer);
        if (showUI) {
          DOM.loading.style.display = 'none';
          DOM.loading.textContent = '데이터를 불러오는 중...';
        }
      });
  }

  // ========================================
  // PIN 인증
  // ========================================
  function savePin() {
    var pinVal = DOM.pinInput.value.trim();
    if (!pinVal) return alert("비밀번호를 입력하세요.");
    storedPin = pinVal;
    sessionStorage.setItem('userPin', pinVal);
    DOM.pinModal.removeAttribute('open');

    // PIN 인증 완료 후 데이터 조회
    fetchProducts({ showUI: true });
  }

  // ========================================
  // 탭 전환 (캐시 기반 조회)
  // ========================================
  function switchTab(tabId) {
    document.querySelectorAll('.tab-content, .nav-tab').forEach(function (el) {
      el.classList.remove('active');
    });
    document.getElementById(tabId).classList.add('active');

    if (tabId === 'inputTab') {
      DOM.tabBtnInput.classList.add('active');
      renderCart();
    } else if (tabId === 'listTab') {
      DOM.tabBtnList.classList.add('active');
      DOM.floatingBtn.style.display = 'none';

      // 캐시 유효시간(30초) 초과 시 서버 호출, 유효하면 즉시 렌더링
      var now = Date.now();
      if (now - lastFetchTime > CACHE_TTL || allProducts.length === 0) {
        fetchProducts({ showUI: true });
      } else {
        renderList();
      }
    }
  }

  // ========================================
  // 장바구니 (입고 대기열 & Upsert 검증)
  // ========================================
  function addToCart(e) {
    e.preventDefault();

    var pCode = DOM.productCode.value.toUpperCase().trim();
    var pName = DOM.productName.value.trim();
    var eDate = DOM.expiryDate.value;
    var rDate = DOM.receivedDate.value;
    var ins   = DOM.inspector.value.trim();

    localStorage.setItem('lastInspector', ins);

    // 1. 대기열(장바구니) 내 중복 체크
    var stagedIndex = stagedItems.findIndex(function (it) {
      return it.productCode === pCode && it.expiryDate === eDate;
    });

    if (stagedIndex >= 0) {
      var overwriteStaged = confirm(
        "이미 임시 대기열에 동일한 유통기한의 상품이 담겨 있습니다.\n입고 정보를 새 값(입고일: " + rDate + ", 조사자: " + ins + ")으로 갱신하시겠습니까?"
      );
      if (overwriteStaged) {
        stagedItems[stagedIndex] = {
          productCode:  pCode,
          productName:  pName,
          expiryDate:   eDate,
          receivedDate: rDate,
          inspector:    ins
        };
        saveStagedItems();
        resetInputForm();
      }
      return;
    }

    // 2. 기존 재고 데이터와의 중복 체크 (Upsert 안내)
    var existingProduct = allProducts.find(function (it) {
      return it.productCode === pCode && it.expiryDate === eDate;
    });

    if (existingProduct) {
      var proceedUpsert = confirm(
        "💡 [동일 유통기한 중복 안내]\n\n" +
        "해당 상품(코드: " + pCode + ", 유통기한: " + eDate + ")은 이미 재고에 등록되어 있습니다.\n\n" +
        "대기열에 추가하여 서버로 일괄 전송 시 기존 행이 최신 입고 정보로 자동 갱신(덮어쓰기)됩니다.\n계속 진행하시겠습니까?"
      );
      if (!proceedUpsert) {
        return;
      }
    }

    // 신규 항목 대기열 추가
    stagedItems.push({
      productCode:  pCode,
      productName:  pName,
      expiryDate:   eDate,
      receivedDate: rDate,
      inspector:    ins
    });

    saveStagedItems();
    resetInputForm();
  }

  function resetInputForm() {
    // 폼 초기화 (입고날짜와 조사자는 유지하여 연속 입력 편의 제공)
    DOM.productCode.value = '';
    DOM.productName.value = '';
    DOM.expiryDate.value  = '';
    DOM.productCode.focus();
  }

  function removeFromCart(index) {
    stagedItems.splice(index, 1);
    saveStagedItems();
  }

  function renderCart() {
    if (stagedItems.length === 0) {
      DOM.cartSection.style.display = 'none';
      DOM.floatingBtn.style.display = 'none';
      return;
    }

    DOM.cartSection.style.display = 'block';
    DOM.cartList.innerHTML = '';

    var fragment = document.createDocumentFragment();

    stagedItems.forEach(function (item, index) {
      var div = document.createElement('div');
      div.className = 'cart-item';
      div.innerHTML =
        '<div class="cart-item-info">' +
          '<strong>' + escapeHTML(item.productName) + '</strong>' +
          '<span>[' + escapeHTML(item.productCode) + '] 유통기한: ' + escapeHTML(item.expiryDate) + ' (입고: ' + escapeHTML(item.receivedDate) + ')</span>' +
        '</div>' +
        '<button class="remove-btn" type="button" data-index="' + index + '">❌</button>';
      fragment.appendChild(div);
    });

    DOM.cartList.appendChild(fragment);

    // 플로팅 버튼 활성화
    DOM.floatingBtn.style.display = 'block';
    DOM.floatingBtn.innerText = '📦 총 ' + stagedItems.length + '건 서버로 일괄 전송';
  }

  // ========================================
  // 일괄 전송
  // ========================================
  function submitBatch() {
    if (!storedPin) {
      DOM.pinModal.setAttribute('open', true);
      return;
    }

    DOM.floatingBtn.disabled = true;
    DOM.floatingBtn.innerText = "⏳ 전송 중... 잠시만 기다려주세요";

    var payload = {
      pin: storedPin,
      items: stagedItems
    };

    fetch(GAS_WEB_APP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    })
      .then(function (res) { return res.json(); })
      .then(function (res) {
        if (res.result === "success") {
          var msg = stagedItems.length + '건이 성공적으로 처리되었습니다.';
          if (res.updated > 0) {
            msg += '\n(신규 추가: ' + res.inserted + '건 / 기존 갱신: ' + res.updated + '건)';
          }
          alert(msg);

          stagedItems = [];
          saveStagedItems(); // 로컬스토리지 대기열도 비움

          lastFetchTime = 0; // 캐시 무효화
          fetchProducts();
        } else {
          alert("오류: " + res.message);
          if (res.code === "UNAUTHORIZED" || (res.message && res.message.includes("비밀번호"))) {
            sessionStorage.removeItem('userPin');
            storedPin = "";
            DOM.pinModal.setAttribute('open', true);
          }
        }
      })
      .catch(function (err) { alert("통신 중 오류가 발생했습니다: " + err); })
      .finally(function () {
        DOM.floatingBtn.disabled = false;
        if (stagedItems.length > 0) {
          DOM.floatingBtn.innerText = '📦 총 ' + stagedItems.length + '건 서버로 일괄 전송';
        }
      });
  }

  // ========================================
  // 물품 삭제 ([상품코드 + 유통기한] 단일 매칭)
  // ========================================

  // 삭제 확인 모달 표시
  function showDeleteModal(btn) {
    if (isDeleting) return;

    pendingDeleteItem = {
      productCode:  btn.dataset.code,
      expiryDate:   btn.dataset.expiry,
      productName:  btn.dataset.name,
      btnElement:   btn
    };

    DOM.deleteModalMsg.innerHTML =
      '「' + escapeHTML(btn.dataset.name) + '」 항목을 삭제하시겠습니까?<br>' +
      '<small style="color:#bbc6cd; font-size:1em">유통기한: ' + escapeHTML(btn.dataset.expiry) + '</small>';

    // 사유 라디오 초기화 (폐기 기본 선택)
    var defaultRadio = document.querySelector('input[name="deleteReason"][value="폐기"]');
    if (defaultRadio) defaultRadio.checked = true;

    // 삭제자 이름 복원 (최근 삭제자 -> 없으면 최근 조사자)
    var savedDeleter = localStorage.getItem('lastDeleter') || localStorage.getItem('lastInspector') || '';
    if (DOM.deleterInput) {
      DOM.deleterInput.value = savedDeleter;
    }

    DOM.deleteModal.setAttribute('open', true);
    if (DOM.deleterInput && !savedDeleter) {
      DOM.deleterInput.focus();
    }
  }

  // 삭제 모달 닫기
  function closeDeleteModal() {
    DOM.deleteModal.removeAttribute('open');
    pendingDeleteItem = null;
  }

  // 삭제 실행
  function confirmDelete() {
    if (!pendingDeleteItem) return;

    var deleter = DOM.deleterInput ? DOM.deleterInput.value.trim() : '';
    if (!deleter) {
      alert("삭제자 이름을 입력해 주세요.");
      if (DOM.deleterInput) DOM.deleterInput.focus();
      return;
    }

    if (!storedPin) {
      closeDeleteModal();
      DOM.pinModal.setAttribute('open', true);
      return;
    }

    localStorage.setItem('lastDeleter', deleter);

    var item = pendingDeleteItem;
    var card = item.btnElement.closest('.card');

    // 모달 닫기 + 카드에 로딩 오버레이 + 중복 삭제 방지
    DOM.deleteModal.removeAttribute('open');
    card.classList.add('card-deleting');
    isDeleting = true;

    var deleteReason = document.querySelector('input[name="deleteReason"]:checked').value;

    var payload = {
      pin: storedPin,
      action: "delete",
      productCode:  item.productCode,
      expiryDate:   item.expiryDate,
      deleteReason: deleteReason,
      deleter:      deleter
    };

    fetch(GAS_WEB_APP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    })
      .then(function (res) { return res.json(); })
      .then(function (res) {
        if (res.result === "success") {
          alert("삭제되었습니다.");
          // 로컬 데이터에서 [상품코드 + 유통기한] 일치 항목 제거
          var removed = false;
          allProducts = allProducts.filter(function (p) {
            if (!removed &&
                p.productCode === item.productCode &&
                p.expiryDate === item.expiryDate) {
              removed = true;
              return false;
            }
            return true;
          });
          lastFetchTime = 0; // 캐시 무효화
          renderList();
        } else {
          if (res.code === "ALREADY_DELETED" || (res.message && res.message.includes("이미 다른 사용자")) || (res.message && res.message.includes("존재하지 않는"))) {
            alert("이미 다른 사용자에 의해 처리된 물품입니다.\n최신 목록으로 자동 갱신합니다.");
            lastFetchTime = 0;
            fetchProducts({ showUI: true });
          } else {
            alert("삭제 실패: " + res.message);
            card.classList.remove('card-deleting');
            if (res.code === "UNAUTHORIZED" || (res.message && res.message.includes("비밀번호"))) {
              sessionStorage.removeItem('userPin');
              storedPin = "";
              DOM.pinModal.setAttribute('open', true);
            }
          }
        }
      })
      .catch(function (err) {
        alert("통신 중 오류가 발생했습니다: " + err);
        card.classList.remove('card-deleting');
      })
      .finally(function () {
        pendingDeleteItem = null;
        isDeleting = false;
      });
  }

  // ========================================
  // 목록 조회 · 필터링
  // ========================================
  function setFilter(status) {
    currentFilter = status;
    currentPage = 1; // 필터 변경 시 페이지 초기화
    renderList();
  }

  function renderList() {
    var searchKeyword = DOM.searchInput.value.toLowerCase().trim();
    DOM.productList.innerHTML = '';

    var filtered = allProducts.filter(function (item) {
      var matchesStatus = (item.status === currentFilter);
      var matchesSearch = item.productName.toLowerCase().includes(searchKeyword) ||
                          item.productCode.toLowerCase().includes(searchKeyword);
      return matchesStatus && matchesSearch;
    });

    if (filtered.length === 0) {
      DOM.productList.innerHTML = '<p class="empty-message">조회된 데이터가 없습니다.</p>';
      return;
    }

    var fragment = document.createDocumentFragment();

    // 페이지네이션 — 표시할 범위 계산 (최신순 역방향)
    var startIndex = Math.max(filtered.length - currentPage * PAGE_SIZE, 0);

    for (var i = filtered.length - 1; i >= startIndex; i--) {
      var item = filtered[i];
      var badgeClass = "badge-secondary";
      if (item.status === "폐기") badgeClass = "badge-danger";
      else if (item.status === "유통기한 임박상품") badgeClass = "badge-warning";
      else if (item.status === "OK") badgeClass = "badge-success";

      var card = document.createElement('div');
      card.className = 'card';
      card.innerHTML =
        '<div class="card-header">' +
          '<span class="card-title">' + escapeHTML(item.productName) + '</span>' +
          '<div class="card-header-actions">' +
            '<span class="badge ' + badgeClass + '">' + escapeHTML(item.status || '기타') + '</span>' +
            '<button type="button" class="card-delete-btn" ' +
              'data-code="' + escapeHTML(item.productCode) + '" ' +
              'data-expiry="' + escapeHTML(item.expiryDate) + '" ' +
              'data-name="' + escapeHTML(item.productName) + '">✕</button>' +
          '</div>' +
        '</div>' +
        '<div class="card-info"><b>코드:</b> ' + escapeHTML(item.productCode) + '</div>' +
        '<div class="card-info"><b>유통기한:</b> ' + escapeHTML(item.expiryDate) + '</div>' +
        '<div class="card-info"><b>입고일자:</b> ' + escapeHTML(item.receivedDate) + ' | <b>조사자:</b> ' + escapeHTML(item.inspector) + '</div>';
      fragment.appendChild(card);
    }

    // "더 보기" 버튼
    if (startIndex > 0) {
      var moreBtn = document.createElement('button');
      moreBtn.className = 'load-more-btn';
      moreBtn.textContent = startIndex + '건 더 보기';
      moreBtn.addEventListener('click', function () {
        currentPage++;
        renderList();
      });
      fragment.appendChild(moreBtn);
    }

    DOM.productList.appendChild(fragment);
  }

  // ========================================
  // 실행
  // ========================================
  init();

});
