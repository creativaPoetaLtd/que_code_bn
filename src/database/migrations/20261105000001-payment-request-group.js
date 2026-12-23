"use strict";

/**
 * Payment requests sent to several people at once share a groupId, so they can be shown as
 * one row ("Dinner · 3 people · 2 paid"). Null for a request to a single person.
 */
module.exports = {
  up: async (queryInterface, Sequelize) => {
    const tables = await queryInterface.showAllTables();
    if (!tables.includes("PaymentRequests")) return;
    const columns = await queryInterface.describeTable("PaymentRequests");
    if (!columns.groupId) {
      await queryInterface.addColumn("PaymentRequests", "groupId", {
        type: Sequelize.UUID,
        allowNull: true,
      });
    }
    const indexes = await queryInterface.showIndex("PaymentRequests");
    if (!indexes.some((index) => index.name === "payment_requests_group_idx")) {
      await queryInterface.addIndex("PaymentRequests", ["groupId"], { name: "payment_requests_group_idx" });
    }
  },

  down: async (queryInterface) => {
    const tables = await queryInterface.showAllTables();
    if (!tables.includes("PaymentRequests")) return;
    await queryInterface.removeIndex("PaymentRequests", "payment_requests_group_idx").catch(() => {});
    const columns = await queryInterface.describeTable("PaymentRequests");
    if (columns.groupId) await queryInterface.removeColumn("PaymentRequests", "groupId");
  },
};
