import { forwardRef, useMemo } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import Drawer from "antd/es/drawer/index.js";
import Select from "antd/es/select/index.js";
import Table from "antd/es/table/index.js";

const roots = new WeakMap();
const loadingRows = Array.from({ length: 4 }, (_, index) => ({ id: `loading-${index}`, skeleton: true }));
const OrdersBody = forwardRef(function OrdersBody(props, ref) {
  return <tbody {...props} ref={ref} id="orders-body" />;
});
const tableComponents = { body: { wrapper: OrdersBody } };
const tableLocale = { emptyText: <span className="table-empty">没有符合条件的订单</span> };
const drawerClasses = {
  header: "mock-drawer-header",
  body: "mock-drawer-body",
  content: "mock-drawer-content",
  mask: "mock-drawer-mask drawer-scrim",
  wrapper: "mock-drawer-wrapper",
};
const drawerRootStyle = { position: "absolute" };
const disabledMotion = { motionName: "", motionAppear: false, motionEnter: false, motionLeave: false };

function Orders({ orders, statuses, stores, targetId, menuId, loading, money }) {
  const columns = useMemo(() => [
    {
      key: "order",
      title: "订单信息",
      onCell: (order) => order.skeleton ? { colSpan: 7 } : {},
      render: (_, order) => order.skeleton ? <div className="skeleton" /> : <>
        <span className="order-number">{order.id}</span>
        <span className="order-sub">11-28 {order.time}</span>
      </>,
    },
    {
      key: "recipient",
      title: "店铺 / 收货人",
      render: (_, order) => <><span>{stores[order.store]}</span><span className="order-sub">{order.customer}</span></>,
    },
    { key: "item", title: "商品", render: (_, order) => <span className="order-inline">{order.item}</span> },
    { key: "channel", title: "渠道", render: (_, order) => <span className="site-pill">{order.channel}</span> },
    {
      key: "amount",
      title: "实付金额",
      className: "order-amount",
      render: (_, order) => order.skeleton ? null : money(order.total),
    },
    { key: "status", title: "状态", render: (_, order) => <Status order={order} label={statuses[order.status]} /> },
    {
      key: "actions",
      title: "操作",
      render: (_, order) => <OrderActions orderId={order.id} menuOpen={order.id === menuId} />,
    },
  ].map((column, index) => index === 0 ? column : {
    ...column,
    onCell: (order) => order.skeleton ? { colSpan: 0 } : {},
  }), [menuId, money, statuses, stores]);

  return <Table
    className="order-antd-table"
    columns={columns}
    components={tableComponents}
    dataSource={loading ? loadingRows : orders}
    locale={tableLocale}
    onRow={(order) => order.skeleton ? { "aria-hidden": true } : { "data-order-row": order.id }}
    pagination={false}
    rowClassName={(order) => order.skeleton ? "" : `order-row${order.id === targetId ? " target-order" : ""}`}
    rowKey="id"
    size="middle"
  />;
}

function Status({ order, label }) {
  return <span className={`status-pill status-${order.status}`}>{label}</span>;
}

function OrderActions({ orderId, menuOpen }) {
  return <div className="row-menu-wrap">
    <button type="button" className="row-more" data-op="menu" data-value={orderId} aria-expanded={menuOpen} aria-label={`${orderId} 更多操作`}>
      更多 <span aria-hidden="true">⌄</span>
    </button>
    {menuOpen ? <div className="row-menu"><button type="button" data-op="details" data-value={orderId}>查看详情</button></div> : null}
  </div>;
}

function Products({ parcel, scenario, money }) {
  return <div className="parcel-body" data-package={parcel.id}>
    {parcel.entries.map((item) => <div key={item.id} className="product-row" data-item={item.id}>
      <span className="product-icon" aria-hidden="true">{item.icon}</span>
      <span className="product-info"><strong>{item.name}</strong><small>{item.spec} · {item.id}</small></span>
      <span className="product-price">{money(item.price)}</span>
      {scenario === "redesign" ? <span className="line-operation">
        <button type="button" className="product-action action-link" data-command="edit-product" data-op="edit-item" data-value={item.id}>编辑</button>
      </span> : <button type="button" className="product-action action-link item-edit" data-op="edit-item" data-value={item.id}>编辑</button>}
    </div>)}
  </div>;
}

function Parcel({ parcel, expanded, scenario, money }) {
  return <section className="parcel-card">
    <button type="button" className="parcel-toggle" data-op="package" data-value={parcel.id} aria-expanded={expanded}>
      <span><strong>{parcel.name}</strong><small>{parcel.entries.length} 件商品 · 标准配送</small></span>
      <span aria-hidden="true">{expanded ? "−" : "+"}</span>
    </button>
    {expanded ? <Products parcel={parcel} scenario={scenario} money={money} /> : null}
  </section>;
}

function DetailContent({ order, detailTab, openParcelId, parcels, scenario, money }) {
  return <>
    <div className="detail-summary">
      <div><Status order={order} label={order.statusName} /><p>{order.storeName} · {order.channel}</p></div>
      <div><span className="order-sub">订单金额</span><strong>{money(order.total)}</strong></div>
    </div>
    <section className="address-card">
      <div><h3>收货信息</h3><p>{order.customer} · {order.phone}</p><p>海汀市观澜区观澜大道 12 号</p></div>
      <button type="button" className="action-link address-edit" data-op="edit-address">编辑</button>
    </section>
    <div className="drawer-tabs">
      <button type="button" className={`tab-button${detailTab === "overview" ? " is-active" : ""}`} data-op="detail-tab" data-value="overview" aria-pressed={detailTab === "overview"}>订单概览</button>
      <button type="button" className={`tab-button${detailTab === "packages" ? " is-active" : ""}`} data-op="detail-tab" data-value="packages" aria-pressed={detailTab === "packages"}>包裹明细</button>
    </div>
    {detailTab === "packages" ? parcels.map((parcel) => <Parcel key={parcel.id} parcel={parcel} expanded={openParcelId === parcel.id} scenario={scenario} money={money} />) :
      <dl className="detail-grid">
        <div><dt>下单时间</dt><dd>2026-11-28 {order.time}</dd></div>
        <div><dt>支付方式</dt><dd>在线支付</dd></div>
        <div><dt>配送方式</dt><dd>标准配送</dd></div>
        <div><dt>仓库</dt><dd>海汀中心仓</dd></div>
      </dl>}
  </>;
}

function OrderDrawer({ order, detailLoading, generation, detailTab, openParcelId, parcels, scenario, onClose, money }) {
  const close = (event) => {
    event.stopPropagation();
    onClose();
  };
  return <Drawer
    aria-label={`订单详情 ${order.id}`}
    autoFocus={false}
    classNames={drawerClasses}
    closable={false}
    getContainer={false}
    keyboard={false}
    maskMotion={disabledMotion}
    motion={disabledMotion}
    onClose={close}
    open
    rootClassName="mock-order-drawer"
    rootStyle={drawerRootStyle}
    title={<header className="drawer-head">
      <div><div className="order-sub">订单管理 / 订单详情</div><h2 className="drawer-title">订单详情</h2><div className="order-number">{order.id}</div></div>
      <button type="button" className="drawer-close" aria-label="关闭订单详情" data-op="close-details" onClick={close}>×</button>
    </header>}
    width="min(100%, 550px)"
  >
    <section className="drawer-panel" id={`detail-${generation}`} data-order={order.id}>
      <div className="drawer-content" aria-busy={detailLoading ? true : undefined}>
        {detailLoading ? <><div className="skeleton" aria-hidden="true" /><div className="skeleton" aria-hidden="true" /><p role="status">正在加载订单详情…</p></> :
          <DetailContent order={order} detailTab={detailTab} openParcelId={openParcelId} parcels={parcels} scenario={scenario} money={money} />}
      </div>
    </section>
  </Drawer>;
}

function renderInto(host, element) {
  let root = roots.get(host);
  if (!root) {
    root = createRoot(host);
    roots.set(host, root);
  }
  // The recorder queries the live DOM as soon as a replay step changes it.
  flushSync(() => root.render(element));
}

window.mockAntd = {
  renderOrders(host, props) {
    renderInto(host, <Orders {...props} />);
  },
  renderSelect(host, { id, value, options, onChange, disabled, label, className }) {
    renderInto(host, <Select
      id={id}
      aria-label={label}
      className={className}
      disabled={disabled}
      getPopupContainer={() => host}
      onChange={onChange}
      options={options}
      value={value}
      virtual={false}
    />);
  },
  renderDrawer(host, props) {
    renderInto(host, props.order ? <OrderDrawer {...props} /> : null);
  },
};
